import type * as XLSXTypes from 'xlsx';
import type {
  Apartment,
  AppSettings,
  BackfillBankTransaction,
  BackfillDraft,
  BackfillPhotoAttachment,
  BackfillServiceSource,
  BackfillSourceType,
  Contact,
  ContactRole,
  CoreGroup,
  Job,
  JobItem,
  Machine,
  Material,
  PaymentEntry,
  PaymentStatus,
  Referrer,
  ServiceType,
} from '../types/models.ts';
import {
  ALL_CORE_GROUPS,
  diffDaysISO,
  evaluateMachineCoreDue,
} from './dueEngine.ts';
import { normalizeUnitCode } from './excelImporter.ts';
import { buildDefaultJobItemForCoreGroup } from './defaultCoreMaterials.ts';
import { computeCommissionAmount, getJobStatsDate } from './statsEngine.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';
import { newUUID } from './uuid.ts';
import { normalizePhoneVN } from './zalo.ts';

// =========================================================================
// 1. CHUẨN HÓA & BỎ QUA NGƯỜI CHUYỂN KHÔNG PHẢI KHÁCH
// =========================================================================

export function normalizeBankSenderKey(raw?: string): string {
  return stripVietnameseAccents(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isIgnoredBankSender(
  senderName: string | undefined,
  ignoredSenders: string[] | undefined
): boolean {
  const key = normalizeBankSenderKey(senderName);
  if (!key || !ignoredSenders || ignoredSenders.length === 0) return false;
  return ignoredSenders.some((ign) => {
    const ignKey = normalizeBankSenderKey(ign);
    return Boolean(ignKey) && (key === ignKey || key.includes(ignKey) || ignKey.includes(key));
  });
}

export function addIgnoredBankSender(
  existing: string[] | undefined,
  senderName: string
): string[] {
  const key = normalizeBankSenderKey(senderName);
  if (!key) return existing ?? [];
  const list = [...(existing ?? [])];
  if (!list.some((x) => normalizeBankSenderKey(x) === key)) {
    list.push(senderName.trim());
  }
  return list;
}

// =========================================================================
// 2. KHỚP CĂN HỘ & KHÁCH HÀNG HIỆN CÓ TỪ CHỮ / MÃ CĂN / SĐT / NGƯỜI CHUYỂN
// =========================================================================

function compactAlnum(raw?: string): string {
  return stripVietnameseAccents(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export interface ApartmentMatchSuggestion {
  apartment?: Apartment;
  machine?: Machine;
  contact?: Contact;
  confidence: 'high' | 'medium' | 'none';
  reason?: string;
}

export function suggestApartmentFromSignals(params: {
  unitCode?: string;
  customerName?: string;
  phone?: string;
  freeText?: string;
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
}): ApartmentMatchSuggestion {
  const activeApts = params.apartments.filter((a) => !a.deleted);
  const activeMachines = params.machines.filter((m) => !m.deleted);
  const activeContacts = params.contacts.filter((c) => !c.deleted);
  const contactById = new Map(activeContacts.map((c) => [c.id, c]));

  const pickMachineAndContact = (apt: Apartment) => {
    const mac = activeMachines.find((m) => m.apartmentId === apt.id);
    const ctId = apt.currentTenantContactId || apt.ownerContactId;
    const ct = ctId ? contactById.get(ctId) : undefined;
    return { mac, ct };
  };

  // 1. Khớp trực tiếp theo mã căn chuẩn hóa
  const normQuery = normalizeUnitCode(params.unitCode || '');
  const compactQuery = compactAlnum(params.unitCode);
  if (normQuery || compactQuery.length >= 3) {
    const exact = activeApts.find((a) => {
      if (normQuery && a.normalizedUnitCode && a.normalizedUnitCode === normQuery) return true;
      const aCompact = compactAlnum(a.normalizedUnitCode || a.unitCode);
      return compactQuery.length >= 3 && aCompact === compactQuery;
    });
    if (exact) {
      const { mac, ct } = pickMachineAndContact(exact);
      return {
        apartment: exact,
        machine: mac,
        contact: ct,
        confidence: 'high',
        reason: `Khớp mã căn ${exact.normalizedUnitCode || exact.unitCode}`,
      };
    }
  }

  // 2. Tìm mã căn ẩn trong nội dung chuyển khoản / mô tả tự do
  const textCompact = compactAlnum(params.freeText);
  if (textCompact.length >= 4) {
    // Ưu tiên mã căn dài hơn để tránh khớp nhầm mã quá ngắn
    const sortedApts = [...activeApts].sort(
      (a, b) =>
        compactAlnum(b.normalizedUnitCode || b.unitCode).length -
        compactAlnum(a.normalizedUnitCode || a.unitCode).length
    );
    for (const apt of sortedApts) {
      const uCompact = compactAlnum(apt.normalizedUnitCode || apt.unitCode);
      if (uCompact.length >= 4 && textCompact.includes(uCompact)) {
        const { mac, ct } = pickMachineAndContact(apt);
        return {
          apartment: apt,
          machine: mac,
          contact: ct,
          confidence: 'high',
          reason: `Nội dung chứa mã căn ${apt.normalizedUnitCode || apt.unitCode}`,
        };
      }
    }
  }

  // 3. Khớp theo SĐT
  const cleanPhone = normalizePhoneVN(params.phone);
  if (cleanPhone.length >= 9) {
    const matchedCt = activeContacts.find((c) => normalizePhoneVN(c.phone) === cleanPhone);
    if (matchedCt) {
      const apt = activeApts.find(
        (a) =>
          a.ownerContactId === matchedCt.id ||
          a.currentTenantContactId === matchedCt.id ||
          (a.occupancyHistory ?? []).some((h) => h.contactId === matchedCt.id)
      );
      if (apt) {
        const { mac } = pickMachineAndContact(apt);
        return {
          apartment: apt,
          machine: mac,
          contact: matchedCt,
          confidence: 'high',
          reason: `Khớp SĐT khách ${matchedCt.name}`,
        };
      }
    }
  }

  // 4. Khớp theo tên người chuyển / tên khách (phải khớp rõ ràng để tránh đoán bừa)
  const senderNorm = normalizeBankSenderKey(params.customerName);
  const textNorm = normalizeBankSenderKey(params.freeText);
  if (senderNorm.length >= 3 || textNorm.length >= 4) {
    const candidates: Array<{ apt: Apartment; ct: Contact; score: number }> = [];
    for (const ct of activeContacts) {
      const ctNorm = normalizeBankSenderKey(ct.name);
      if (ctNorm.length < 3) continue;
      // Loại bỏ tiền tố xưng hô anh/chi/co/chu khi so sánh với tên ngân hàng
      const ctCore = ctNorm.replace(/^(anh|chi|co|chu|em|ban|ms|mr)\s+/, '').trim();
      if (ctCore.length < 2) continue;

      let score = 0;
      if (senderNorm && (senderNorm === ctCore || senderNorm === ctNorm)) {
        score = 90;
      } else if (
        senderNorm &&
        ctCore.split(' ').length >= 2 &&
        senderNorm.includes(ctCore)
      ) {
        score = 75;
      } else if (
        senderNorm &&
        senderNorm.split(' ').length >= 2 &&
        ctCore.split(' ').length >= 2 &&
        ctCore.split(' ').every((tok) => senderNorm.split(' ').includes(tok))
      ) {
        score = 70;
      } else if (textNorm && ctCore.split(' ').length >= 2 && textNorm.includes(ctCore)) {
        score = 55;
      }

      if (score >= 55) {
        const apt = activeApts.find(
          (a) => a.ownerContactId === ct.id || a.currentTenantContactId === ct.id
        );
        if (apt) {
          candidates.push({ apt, ct, score });
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    // Chỉ gợi ý tự động nếu có ứng viên nổi trội rõ ràng
    if (
      candidates.length === 1 ||
      (candidates.length >= 2 && candidates[0].score >= candidates[1].score + 15)
    ) {
      const best = candidates[0];
      const { mac } = pickMachineAndContact(best.apt);
      return {
        apartment: best.apt,
        machine: mac,
        contact: best.ct,
        confidence: best.score >= 75 ? 'high' : 'medium',
        reason: `Khớp tên khách ${best.ct.name}`,
      };
    }
  }

  return { confidence: 'none' };
}

// =========================================================================
// 3. NGUỒN 1: GOM ẢNH ĐIỆN THOẠI THEO EXIF (CÙNG NGÀY, CÁCH NHAU <= 2 GIỜ)
// =========================================================================

export interface RawPhotoForGrouping {
  id: string;
  fileName: string;
  dateISO: string;
  timeHHmm?: string;
  takenAtISO?: string;
  epochMs: number;
  dateUncertain: boolean;
  blob?: Blob;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

/**
 * Gom danh sách ảnh điện thoại thành các nháp Nhập bù:
 * - Ảnh chụp CÙNG NGÀY (`dateISO`) và cách ảnh liền trước <= 2 giờ (`120 phút`) -> gom chung 1 nháp!
 * - Nếu ảnh mất EXIF (`dateUncertain: true`), vẫn gom theo ngày sửa file và giữ cờ `dateUncertain: true`.
 */
export function groupPhotosIntoBackfillDrafts(
  photos: RawPhotoForGrouping[],
  options?: { nowISO?: string; idGenerator?: () => string }
): BackfillDraft[] {
  if (photos.length === 0) return [];
  const nowISO = options?.nowISO ?? new Date().toISOString();
  const genId = options?.idGenerator ?? newUUID;

  const sorted = [...photos].sort((a, b) => {
    const cmpDate = a.dateISO.localeCompare(b.dateISO);
    if (cmpDate !== 0) return cmpDate;
    return a.epochMs - b.epochMs;
  });

  const groups: RawPhotoForGrouping[][] = [];
  for (const photo of sorted) {
    const lastGroup = groups[groups.length - 1];
    if (!lastGroup) {
      groups.push([photo]);
      continue;
    }
    const prev = lastGroup[lastGroup.length - 1];
    const sameDay = prev.dateISO === photo.dateISO;
    const withinTwoHours = Math.abs(photo.epochMs - prev.epochMs) <= TWO_HOURS_MS;

    if (sameDay && withinTwoHours) {
      lastGroup.push(photo);
    } else {
      groups.push([photo]);
    }
  }

  return groups.map((grp) => {
    const hasCertain = grp.some((p) => !p.dateUncertain);
    const rep = grp.find((p) => !p.dateUncertain) ?? grp[0];
    const attachments: BackfillPhotoAttachment[] = grp.map((p, idx) => ({
      id: p.id,
      fileName: p.fileName,
      takenAtISO: p.takenAtISO,
      takenDateISO: p.dateISO,
      takenTimeHHmm: p.timeHHmm,
      dateUncertain: p.dateUncertain,
      blob: p.blob,
      mimeType: p.mimeType,
      sizeBytes: p.sizeBytes,
      width: p.width,
      height: p.height,
      category: idx === 0 ? 'truoc' : idx === 1 ? 'sau' : 'khac',
    }));

    return {
      id: genId(),
      sources: ['photo'],
      status: 'pending',
      dateISO: rep.dateISO,
      dateUncertain: !hasCertain,
      serviceTypes: [],
      serviceTypeSource: 'empty',
      coreGroupsReplaced: [],
      items: [],
      collectedAmount: 0,
      paymentStatus: 'da_thu_tien_mat',
      paidDate: rep.dateISO,
      deductInventory: false,
      attachPhotos: true,
      photos: attachments,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
  });
}

// =========================================================================
// 4. NGUỒN 3: ĐỌC SAO KÊ NGÂN HÀNG EXCEL / CSV TRÊN MÁY (CHỈ LẤY TIỀN VÀO)
// =========================================================================

function parseBankDateCell(val: unknown): string | undefined {
  if (val === null || val === undefined || val === '') return undefined;

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Excel serial date (số ngày từ 1899-12-30)
  if (typeof val === 'number' && val > 35000 && val < 65000) {
    const utcMs = Math.round((val - 25569) * 86400 * 1000);
    const dt = new Date(utcMs);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const s = String(val).trim();
  // YYYY-MM-DD
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  // DD/MM/YYYY hoặc DD-MM-YYYY (có thể kèm giờ phía sau)
  const vnMatch = s.match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/);
  if (vnMatch) {
    const dd = Number(vnMatch[1]);
    const mm = Number(vnMatch[2]);
    let yyyy = Number(vnMatch[3]);
    if (yyyy < 100) yyyy += 2000;
    if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12 && yyyy >= 2015 && yyyy <= 2040) {
      return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return undefined;
}

function parseBankMoneyCell(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.round(val);
  }
  if (typeof val !== 'string') return 0;
  let s = val.trim();
  if (!s || s === '-' || s === '0') return 0;

  const isNegative = s.startsWith('-') || (s.startsWith('(') && s.endsWith(')'));
  s = s.replace(/^[+\-(]+|[)]+$/g, '').replace(/\s+/g, '').replace(/(vnd|vnđ|đ|d)$/i, '');

  // Xử lý dấu phẩy/chấm:
  // VD "300,000.00" hoặc "300.000,00" hoặc "300,000" hoặc "300.000"
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) {
    s = s.replace(/,/g, '');
  } else if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    s = s.replace(/,/g, '');
  }

  const num = Number(s);
  if (!Number.isFinite(num)) return 0;
  return isNegative ? -Math.round(Math.abs(num)) : Math.round(num);
}

function extractSenderFromBankContent(content: string): string | undefined {
  if (!content) return undefined;
  // Các mẫu phổ biến của ngân hàng VN: "NGUYEN VAN A chuyen khoan...", "IBFT NGUYEN VAN A ...", "TU NGUYEN VAN A"
  const m1 = content.match(
    /(?:TU|FROM|IBFT|MBVCB\.\d+\.|FT\d+\s+)([A-Z][A-Z\s]{4,36}?)(?:\s+(?:CHUYEN|CK|TT|THANH|THAY|A\d|B\d|C\d|RIVANA|NOI DUNG|\d{2,})|$)/i
  );
  if (m1?.[1]) {
    const cleaned = m1[1].trim();
    if (cleaned.split(/\s+/).length >= 2) return cleaned;
  }
  return undefined;
}

export interface BankStatementParseResult {
  transactions: BackfillBankTransaction[];
  skippedOutgoingCount: number;
  skippedIgnoredSenderCount: number;
  headerRowIndex: number;
}

/**
 * Đọc mảng 2 chiều dòng bảng tính sao kê ngân hàng (Excel / CSV) hoàn toàn trên máy.
 * - Tự tìm dòng tiêu đề trong 25 dòng đầu.
 * - CHỈ lấy giao dịch TIỀN VÀO (cột Ghi có / Tiền vào / Credit > 0, hoặc cột Số tiền > 0 khi không phải Ghi nợ / Tiền ra).
 * - Tự bỏ qua các người chuyển đã được đánh dấu "Không phải khách".
 */
export function parseBankStatementRows(
  rows: unknown[][],
  options?: { ignoredSenders?: string[]; idGenerator?: () => string }
): BankStatementParseResult {
  const genId = options?.idGenerator ?? newUUID;
  const ignored = options?.ignoredSenders ?? [];

  let headerIdx = -1;
  let dateCol = -1;
  let creditCol = -1;
  let debitCol = -1;
  let amountCol = -1;
  let typeCol = -1;
  let contentCol = -1;
  let senderCol = -1;
  let refCol = -1;

  const scanLimit = Math.min(rows.length, 30);
  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length < 2) continue;
    const normCells = row.map((c) => stripVietnameseAccents(String(c ?? '')).toLowerCase().trim());

    let dCol = -1;
    let cCol = -1;
    let dbCol = -1;
    let amtCol = -1;
    let tCol = -1;
    let descCol = -1;
    let sCol = -1;
    let rfCol = -1;

    normCells.forEach((cell, idx) => {
      if (!cell) return;
      if (
        dCol < 0 &&
        (cell.includes('ngay') || cell === 'date' || cell.includes('transaction date') || cell.includes('thoi gian'))
      ) {
        dCol = idx;
      } else if (
        cCol < 0 &&
        (cell.includes('ghi co') ||
          cell.includes('tien vao') ||
          cell.includes('phat sinh co') ||
          cell === 'co' ||
          cell === 'credit' ||
          cell.includes('credit amount') ||
          cell.includes('so tien co'))
      ) {
        cCol = idx;
      } else if (
        dbCol < 0 &&
        (cell.includes('ghi no') ||
          cell.includes('tien ra') ||
          cell.includes('phat sinh no') ||
          cell === 'no' ||
          cell === 'debit' ||
          cell.includes('debit amount'))
      ) {
        dbCol = idx;
      } else if (
        amtCol < 0 &&
        (cell.includes('so tien') || cell === 'amount' || cell.includes('gia tri') || cell.includes('bien dong'))
      ) {
        amtCol = idx;
      } else if (
        tCol < 0 &&
        (cell === 'loai' || cell.includes('loai gd') || cell.includes('cr/dr') || cell === 'type')
      ) {
        tCol = idx;
      } else if (
        sCol < 0 &&
        (cell.includes('nguoi chuyen') ||
          cell.includes('nguoi gui') ||
          cell.includes('doi tac') ||
          cell.includes('ten tk doi ung') ||
          cell.includes('sender') ||
          cell.includes('remitter') ||
          cell.includes('ten khach'))
      ) {
        sCol = idx;
      } else if (
        descCol < 0 &&
        (cell.includes('noi dung') ||
          cell.includes('dien giai') ||
          cell.includes('mo ta') ||
          cell.includes('description') ||
          cell.includes('remark') ||
          cell.includes('detail'))
      ) {
        descCol = idx;
      } else if (
        rfCol < 0 &&
        (cell.includes('ma gd') ||
          cell.includes('so but toan') ||
          cell.includes('ma giao dich') ||
          cell.includes('reference') ||
          cell.includes('ref'))
      ) {
        rfCol = idx;
      }
    });

    if (dCol >= 0 && (cCol >= 0 || amtCol >= 0)) {
      headerIdx = r;
      dateCol = dCol;
      creditCol = cCol;
      debitCol = dbCol;
      amountCol = amtCol;
      typeCol = tCol;
      contentCol = descCol;
      senderCol = sCol;
      refCol = rfCol;
      break;
    }
  }

  if (headerIdx < 0) {
    return {
      transactions: [],
      skippedOutgoingCount: 0,
      skippedIgnoredSenderCount: 0,
      headerRowIndex: -1,
    };
  }

  const transactions: BackfillBankTransaction[] = [];
  let skippedOutgoingCount = 0;
  let skippedIgnoredSenderCount = 0;

  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length === 0) continue;

    const dateISO = parseBankDateCell(row[dateCol]);
    if (!dateISO) continue;

    let incomingAmount = 0;
    if (creditCol >= 0) {
      const creditVal = parseBankMoneyCell(row[creditCol]);
      const debitVal = debitCol >= 0 ? Math.abs(parseBankMoneyCell(row[debitCol])) : 0;
      if (creditVal > 0) {
        incomingAmount = creditVal;
      } else if (debitVal > 0) {
        skippedOutgoingCount++;
        continue;
      } else {
        continue;
      }
    } else if (amountCol >= 0) {
      const rawAmt = parseBankMoneyCell(row[amountCol]);
      const typeStr =
        typeCol >= 0 ? stripVietnameseAccents(String(row[typeCol] ?? '')).toLowerCase() : '';
      const isExplicitDebit =
        typeStr === 'dr' ||
        typeStr === 'd' ||
        typeStr.includes('no') ||
        typeStr.includes('ra') ||
        typeStr.includes('chi') ||
        typeStr.includes('debit');

      if (rawAmt <= 0 || isExplicitDebit) {
        if (rawAmt !== 0) skippedOutgoingCount++;
        continue;
      }
      incomingAmount = rawAmt;
    }

    if (incomingAmount <= 0) continue;

    const content = contentCol >= 0 ? String(row[contentCol] ?? '').trim() : '';
    const explicitSender = senderCol >= 0 ? String(row[senderCol] ?? '').trim() : '';
    const senderName = explicitSender || extractSenderFromBankContent(content) || undefined;
    const referenceCode = refCol >= 0 ? String(row[refCol] ?? '').trim() || undefined : undefined;

    if (isIgnoredBankSender(senderName, ignored) || isIgnoredBankSender(content, ignored)) {
      skippedIgnoredSenderCount++;
      continue;
    }

    transactions.push({
      id: genId(),
      dateISO,
      amount: incomingAmount,
      content,
      senderName,
      referenceCode,
    });
  }

  return {
    transactions,
    skippedOutgoingCount,
    skippedIgnoredSenderCount,
    headerRowIndex: headerIdx,
  };
}

/** Đọc trực tiếp file Excel/CSV sao kê đã nạp qua SheetJS (XLSX.read) */
export function parseBankStatementWorkbook(
  workbook: XLSXTypes.WorkBook,
  XLSXLib: typeof XLSXTypes,
  options?: { ignoredSenders?: string[]; idGenerator?: () => string }
): BankStatementParseResult {
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSXLib.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: true,
      defval: '',
    });
    const parsed = parseBankStatementRows(rows, options);
    if (parsed.headerRowIndex >= 0) {
      return parsed;
    }
  }
  return {
    transactions: [],
    skippedOutgoingCount: 0,
    skippedIgnoredSenderCount: 0,
    headerRowIndex: -1,
  };
}

/** Biến danh sách giao dịch ngân hàng tiền vào thành các nháp nguồn 'bank' kèm tự gợi ý căn/khách */
export function buildDraftsFromBankTransactions(params: {
  transactions: BackfillBankTransaction[];
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  nowISO?: string;
  idGenerator?: () => string;
}): BackfillDraft[] {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const genId = params.idGenerator ?? newUUID;

  return params.transactions.map((tx) => {
    const match = suggestApartmentFromSignals({
      customerName: tx.senderName,
      freeText: `${tx.senderName || ''} ${tx.content}`,
      apartments: params.apartments,
      machines: params.machines,
      contacts: params.contacts,
    });

    const unitCode = match.apartment?.normalizedUnitCode || match.apartment?.unitCode;
    return {
      id: genId(),
      sources: ['bank'],
      status: 'pending',
      dateISO: tx.dateISO,
      dateUncertain: false,
      matchedApartmentId: match.apartment?.id,
      matchedMachineId: match.machine?.id,
      matchedContactId: match.contact?.id,
      project: match.apartment?.project,
      unitCode,
      normalizedUnitCode: match.apartment?.normalizedUnitCode,
      customerName: match.contact?.name || tx.senderName,
      customerPhone: match.contact?.phone,
      customerRole: match.contact?.role,
      serviceTypes: [],
      serviceTypeSource: 'empty',
      coreGroupsReplaced: [],
      items: [],
      collectedAmount: tx.amount,
      paymentStatus: 'da_chuyen_khoan',
      paidDate: tx.dateISO,
      paymentNote: [tx.referenceCode ? `Mã GD: ${tx.referenceCode}` : '', tx.content]
        .filter(Boolean)
        .join(' — ')
        .slice(0, 160),
      deductInventory: false,
      attachPhotos: false,
      photos: [],
      bankTransaction: tx,
      referrerId: match.apartment?.defaultReferrerId || match.contact?.referrerId,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
  });
}

// =========================================================================
// 5. NGUỒN 2: CHUYỂN KẾT QUẢ AI ĐỌC ZALO (LÔ) THÀNH NHÁP
// =========================================================================

export interface ZaloBatchExtractedItem {
  unitCode?: string;
  project?: string;
  customerName?: string;
  phone?: string;
  role?: ContactRole;
  dateISO?: string;
  dateUncertain: boolean;
  serviceTypes?: ServiceType[];
  coreGroups?: CoreGroup[];
  amount?: number;
  summary?: string;
  photoAttachment?: BackfillPhotoAttachment;
}

export function buildDraftsFromZaloExtractions(params: {
  items: ZaloBatchExtractedItem[];
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  nowISO?: string;
  idGenerator?: () => string;
}): BackfillDraft[] {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const genId = params.idGenerator ?? newUUID;

  return params.items.map((item) => {
    const match = suggestApartmentFromSignals({
      unitCode: item.unitCode,
      customerName: item.customerName,
      phone: item.phone,
      freeText: `${item.unitCode || ''} ${item.project || ''} ${item.summary || ''}`,
      apartments: params.apartments,
      machines: params.machines,
      contacts: params.contacts,
    });

    const normUnit =
      match.apartment?.normalizedUnitCode ||
      (item.unitCode ? normalizeUnitCode(item.unitCode) : undefined);
    const hasAiServiceTypes = Boolean(item.serviceTypes && item.serviceTypes.length > 0);
    const serviceTypes: ServiceType[] = hasAiServiceTypes ? item.serviceTypes! : [];
    const serviceTypeSource: BackfillServiceSource = hasAiServiceTypes ? 'ai' : 'empty';
    const coreGroups: CoreGroup[] =
      item.coreGroups && item.coreGroups.length > 0
        ? item.coreGroups
        : [];

    const validDate =
      item.dateISO && /^\d{4}-\d{2}-\d{2}$/.test(item.dateISO) ? item.dateISO : undefined;

    return {
      id: genId(),
      sources: ['zalo'],
      status: 'pending',
      dateISO: validDate,
      dateUncertain: item.dateUncertain || !validDate,
      matchedApartmentId: match.apartment?.id,
      matchedMachineId: match.machine?.id,
      matchedContactId: match.contact?.id,
      project: match.apartment?.project || item.project,
      unitCode: match.apartment?.normalizedUnitCode || item.unitCode,
      normalizedUnitCode: normUnit,
      customerName: match.contact?.name || item.customerName,
      customerPhone: match.contact?.phone || normalizePhoneVN(item.phone) || undefined,
      customerRole: item.role || match.contact?.role || 'chua_ro',
      serviceTypes,
      serviceTypeSource,
      coreGroupsReplaced: coreGroups,
      items: [],
      collectedAmount: Math.max(0, Math.round(Number(item.amount) || 0)),
      paymentStatus: 'da_thu_tien_mat',
      paidDate: validDate,
      deductInventory: false,
      attachPhotos: false,
      photos: item.photoAttachment ? [item.photoAttachment] : [],
      zaloSummary: item.summary,
      referrerId: match.apartment?.defaultReferrerId || match.contact?.referrerId,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
  });
}

// =========================================================================
// 6. GHÉP NHÁP TỪ NHIỀU NGUỒN (CÙNG CĂN HOẶC CÙNG SỐ TIỀN & NGÀY LỆCH <= 3 NGÀY)
// =========================================================================

function getDraftCanonicalUnit(d: BackfillDraft): string {
  if (d.matchedApartmentId) return `apt:${d.matchedApartmentId}`;
  const norm = d.normalizedUnitCode || normalizeUnitCode(d.unitCode || '');
  return norm ? `unit:${norm}` : '';
}

function canMergeTwoDrafts(a: BackfillDraft, b: BackfillDraft): boolean {
  if (a.status === 'saved' || b.status === 'saved') return false;
  if (!a.dateISO || !b.dateISO) return false;
  const dayDiff = Math.abs(diffDaysISO(a.dateISO, b.dateISO));
  if (dayDiff > 3) return false;

  const unitA = getDraftCanonicalUnit(a);
  const unitB = getDraftCanonicalUnit(b);

  // Cùng căn -> ghép!
  if (unitA && unitB && unitA === unitB) {
    return true;
  }

  // Nếu cả 2 đều đã rõ 2 căn KHÁC NHAU -> tuyệt đối không ghép theo số tiền!
  if (unitA && unitB && unitA !== unitB) {
    return false;
  }

  // Cùng số tiền (> 0) và không mâu thuẫn căn -> ghép!
  if (a.collectedAmount > 0 && b.collectedAmount > 0 && a.collectedAmount === b.collectedAmount) {
    return true;
  }

  return false;
}

function combineTwoDrafts(a: BackfillDraft, b: BackfillDraft, nowISO: string): BackfillDraft {
  const sourcesSet = new Set<BackfillSourceType>([...a.sources, ...b.sources]);
  const sources: BackfillSourceType[] = (['photo', 'zalo', 'bank'] as BackfillSourceType[]).filter(
    (s) => sourcesSet.has(s)
  );

  // Ưu tiên ngày chắc chắn (ưu tiên giao dịch ngân hàng hoặc EXIF chắc chắn)
  let dateISO = a.dateISO || b.dateISO;
  let dateUncertain = a.dateUncertain && b.dateUncertain;
  if (a.dateUncertain && !b.dateUncertain && b.dateISO) {
    dateISO = b.dateISO;
    dateUncertain = false;
  } else if (!a.dateUncertain && b.dateUncertain && a.dateISO) {
    dateISO = a.dateISO;
    dateUncertain = false;
  } else if (b.bankTransaction && !a.bankTransaction && b.dateISO) {
    // Giữ ngày ảnh hiện trường nếu có EXIF chắc, nhưng lưu ngày CK vào paidDate
    dateISO = a.sources.includes('photo') && !a.dateUncertain && a.dateISO ? a.dateISO : b.dateISO;
  }

  const bankTransaction = a.bankTransaction ?? b.bankTransaction;
  const collectedAmount =
    bankTransaction?.amount ||
    Math.max(a.collectedAmount || 0, b.collectedAmount || 0);

  // Nếu có nguồn ngân hàng -> mặc định Đã chuyển khoản đúng ngày giao dịch!
  const paymentStatus: PaymentStatus = bankTransaction
    ? 'da_chuyen_khoan'
    : a.paymentStatus === 'da_chuyen_khoan' || b.paymentStatus === 'da_chuyen_khoan'
      ? 'da_chuyen_khoan'
      : 'da_thu_tien_mat';

  const paidDate = bankTransaction?.dateISO || a.paidDate || b.paidDate || dateISO;

  // Hợp nhất ảnh (không nhân đôi theo id)
  const photoMap = new Map<string, BackfillPhotoAttachment>();
  for (const p of [...a.photos, ...b.photos]) {
    if (!photoMap.has(p.id)) photoMap.set(p.id, p);
  }
  const photos = Array.from(photoMap.values());

  // Hợp nhất loại việc & nguồn loại việc (ưu tiên 'manual' > 'ai' > 'empty', TUYỆT ĐỐI không tự điền!)
  const srcA: BackfillServiceSource =
    a.serviceTypeSource ?? (a.serviceTypes.length > 0 ? 'ai' : 'empty');
  const srcB: BackfillServiceSource =
    b.serviceTypeSource ?? (b.serviceTypes.length > 0 ? 'ai' : 'empty');

  let serviceTypes: ServiceType[] = [];
  let coreGroupsReplaced: CoreGroup[] = [];
  let serviceTypeSource: BackfillServiceSource = 'empty';

  if (srcA === 'manual' && a.serviceTypes.length > 0) {
    serviceTypes = [...a.serviceTypes];
    coreGroupsReplaced = [...(a.coreGroupsReplaced ?? [])];
    serviceTypeSource = 'manual';
  } else if (srcB === 'manual' && b.serviceTypes.length > 0) {
    serviceTypes = [...b.serviceTypes];
    coreGroupsReplaced = [...(b.coreGroupsReplaced ?? [])];
    serviceTypeSource = 'manual';
  } else {
    serviceTypes = Array.from(new Set([...(a.serviceTypes ?? []), ...(b.serviceTypes ?? [])]));
    coreGroupsReplaced = Array.from(
      new Set([...(a.coreGroupsReplaced ?? []), ...(b.coreGroupsReplaced ?? [])])
    );
    serviceTypeSource = serviceTypes.length > 0 ? 'ai' : 'empty';
  }

  const items = a.items.length > 0 ? a.items : b.items;
  const zaloSummary = [a.zaloSummary, b.zaloSummary].filter(Boolean).join(' | ') || undefined;
  const notes = [a.notes, b.notes].filter(Boolean).join(' • ') || undefined;

  return {
    ...a,
    sources,
    status: a.status === 'skipped' && b.status === 'skipped' ? 'skipped' : 'pending',
    dateISO,
    dateUncertain,
    matchedApartmentId: a.matchedApartmentId || b.matchedApartmentId,
    matchedMachineId: a.matchedMachineId || b.matchedMachineId,
    matchedContactId: a.matchedContactId || b.matchedContactId,
    project: a.project || b.project,
    unitCode: a.unitCode || b.unitCode,
    normalizedUnitCode: a.normalizedUnitCode || b.normalizedUnitCode,
    customerName: a.customerName || b.customerName,
    customerPhone: a.customerPhone || b.customerPhone,
    customerRole:
      a.customerRole && a.customerRole !== 'chua_ro'
        ? a.customerRole
        : b.customerRole || 'chua_ro',
    machineBrand: a.machineBrand || b.machineBrand,
    machineModel: a.machineModel || b.machineModel,
    tdsFeed: a.tdsFeed ?? b.tdsFeed,
    tdsAfterRo: a.tdsAfterRo ?? b.tdsAfterRo,
    tdsAfterFunctional: a.tdsAfterFunctional ?? b.tdsAfterFunctional,
    serviceTypes,
    serviceTypeSource,
    coreGroupsReplaced,
    items,
    collectedAmount,
    paymentStatus,
    paidDate,
    paymentNote: bankTransaction
      ? [bankTransaction.referenceCode ? `Mã GD: ${bankTransaction.referenceCode}` : '', bankTransaction.content]
          .filter(Boolean)
          .join(' — ')
          .slice(0, 160)
      : a.paymentNote || b.paymentNote,
    deductInventory: a.deductInventory || b.deductInventory,
    attachPhotos: photos.length > 0 && (a.attachPhotos || b.attachPhotos || sources.includes('photo')),
    photos,
    bankTransaction,
    zaloSummary,
    referrerId: a.referrerId || b.referrerId,
    notes,
    aiPhotoAnalyzed: a.aiPhotoAnalyzed || b.aiPhotoAnalyzed,
    updatedAt: nowISO,
  };
}

/**
 * Ghép các nháp từ nhiều nguồn (📷 ảnh + 💬 Zalo + 💳 ngân hàng) thành 1 nháp duy nhất
 * khi cùng căn (hoặc cùng số tiền) và ngày lệch <= 3 ngày.
 */
export function mergeBackfillDrafts(
  drafts: BackfillDraft[],
  nowISO = new Date().toISOString()
): BackfillDraft[] {
  const result: BackfillDraft[] = [];

  for (const incoming of drafts) {
    let merged = false;
    for (let i = 0; i < result.length; i++) {
      if (canMergeTwoDrafts(result[i], incoming)) {
        result[i] = combineTwoDrafts(result[i], incoming, nowISO);
        merged = true;
        break;
      }
    }
    if (!merged) {
      result.push({ ...incoming });
    }
  }

  // Lặp thêm 1 vòng phòng trường hợp nháp C nối A và B (bắc cầu: A cùng căn B qua C)
  let changed = true;
  let pass = 0;
  while (changed && pass < 5) {
    changed = false;
    pass++;
    for (let i = 0; i < result.length; i++) {
      for (let j = i + 1; j < result.length; j++) {
        if (canMergeTwoDrafts(result[i], result[j])) {
          result[i] = combineTwoDrafts(result[i], result[j], nowISO);
          result.splice(j, 1);
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }

  return result.sort((a, b) => (b.dateISO || '').localeCompare(a.dateISO || ''));
}

// =========================================================================
// 7. CHỐNG TRÙNG VỚI VIỆC ĐÃ CÓ TRONG APP (KỂ CẢ VIỆC ĐỒNG BỘ TỪ MÁY KIA)
// =========================================================================

/**
 * Kiểm tra toàn bộ hàng chờ nháp so với việc ĐÃ CÓ trong app (kể cả việc đồng bộ từ máy kia).
 * Nếu cùng căn và ngày lệch <= 3 ngày -> đánh dấu `possibleDuplicate = true` và mặc định `status = 'skipped'`.
 */
export function markPossibleDuplicateDrafts(params: {
  drafts: BackfillDraft[];
  existingJobs: Job[];
  apartments: Apartment[];
}): BackfillDraft[] {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const activeJobs = params.existingJobs.filter((j) => !j.deleted && j.status !== 'huy');

  return params.drafts.map((draft) => {
    if (draft.status === 'saved' || !draft.dateISO) return draft;
    const draftAptId = draft.matchedApartmentId;
    const draftNormUnit =
      draft.normalizedUnitCode || normalizeUnitCode(draft.unitCode || '');

    if (!draftAptId && !draftNormUnit) {
      return {
        ...draft,
        possibleDuplicate: false,
        duplicateJobId: undefined,
        duplicateReason: undefined,
      };
    }

    const dupJob = activeJobs.find((job) => {
      const jobDate = getJobStatsDate(job) || (job.scheduledDate || '').slice(0, 10);
      if (!jobDate) return false;
      if (Math.abs(diffDaysISO(draft.dateISO!, jobDate)) > 3) return false;

      if (draftAptId && job.apartmentId === draftAptId) return true;
      const jobApt = aptMap.get(job.apartmentId);
      const jobNormUnit = jobApt?.normalizedUnitCode || normalizeUnitCode(jobApt?.unitCode || '');
      return Boolean(draftNormUnit && jobNormUnit && draftNormUnit === jobNormUnit);
    });

    if (dupJob) {
      const dupDate = getJobStatsDate(dupJob) || dupJob.scheduledDate || '';
      const fromOtherDevice = dupJob.deviceId ? ` (đã có trên hệ thống)` : '';
      return {
        ...draft,
        possibleDuplicate: true,
        duplicateJobId: dupJob.id,
        duplicateReason: `Có thể đã nhập (trùng việc ngày ${dupDate}${fromOtherDevice})`,
        // Mặc định chuyển sang Bỏ nếu đang chờ duyệt
        status: draft.status === 'pending' ? 'skipped' : draft.status,
      };
    }

    return {
      ...draft,
      possibleDuplicate: false,
      duplicateJobId: undefined,
      duplicateReason: undefined,
    };
  });
}

// =========================================================================
// 8. CHUẨN BỊ VẬT TƯ MẶC ĐỊNH (6B.2), KIỂM TRA ĐỦ ĐIỀU KIỆN & TẠO VIỆC THẬT
// =========================================================================

export function isDraftReadyToSave(draft: BackfillDraft): boolean {
  if (draft.status !== 'pending') return false;
  const hasApartment = Boolean(draft.matchedApartmentId);
  const hasDate = Boolean(draft.dateISO && /^\d{4}-\d{2}-\d{2}$/.test(draft.dateISO));
  const hasService = Boolean(draft.serviceTypes && draft.serviceTypes.length > 0);
  return hasApartment && hasDate && hasService;
}

export function getEffectiveServiceSource(draft: Pick<BackfillDraft, 'serviceTypes' | 'serviceTypeSource'>): BackfillServiceSource {
  if (!draft.serviceTypes || draft.serviceTypes.length === 0) return 'empty';
  return draft.serviceTypeSource ?? 'ai';
}

export function isBankOnlyDraft(draft: Pick<BackfillDraft, 'sources'>): boolean {
  return draft.sources.length === 1 && draft.sources[0] === 'bank';
}

export type BackfillQuickServicePreset =
  | 'thay_loi_tho'
  | 'thay_ro'
  | 'thay_full'
  | 'sua_chua'
  | 'lap_dat'
  | 'bao_hanh';

export const BACKFILL_QUICK_SERVICE_PRESETS: Array<{
  key: BackfillQuickServicePreset;
  label: string;
  serviceTypes: ServiceType[];
  coreGroups: CoreGroup[];
}> = [
  { key: 'thay_loi_tho', label: 'Thay 3 lõi thô', serviceTypes: ['thay_loi'], coreGroups: ['loi_tho'] },
  { key: 'thay_ro', label: 'Thay RO', serviceTypes: ['thay_loi'], coreGroups: ['loi_ro'] },
  {
    key: 'thay_full',
    label: 'Thay full',
    serviceTypes: ['thay_loi'],
    coreGroups: ['loi_tho', 'cum_chuc_nang', 'loi_ro'],
  },
  { key: 'sua_chua', label: 'Sửa chữa', serviceTypes: ['sua_chua'], coreGroups: [] },
  { key: 'lap_dat', label: 'Lắp mới', serviceTypes: ['lap_dat'], coreGroups: [] },
  { key: 'bao_hanh', label: 'Bảo hành', serviceTypes: ['bao_hanh'], coreGroups: [] },
];

/**
 * Nút chọn nhanh loại việc 1 chạm ngay trên thẻ nháp:
 * - Đặt rõ nguồn `serviceTypeSource = 'manual'` ("tôi chọn")
 * - Chỉ lúc này mới tự điền vật tư mặc định 6B.2 nếu là loại Thay lõi.
 */
export function applyManualServicePreset(params: {
  draft: BackfillDraft;
  preset: BackfillQuickServicePreset;
  materials: Material[];
  settings: AppSettings;
  nowISO?: string;
}): BackfillDraft {
  const def = BACKFILL_QUICK_SERVICE_PRESETS.find((p) => p.key === params.preset);
  if (!def) return params.draft;
  const nextBase: BackfillDraft = {
    ...params.draft,
    serviceTypes: [...def.serviceTypes],
    serviceTypeSource: 'manual',
    coreGroupsReplaced: [...def.coreGroups],
    items: [],
    updatedAt: params.nowISO ?? new Date().toISOString(),
  };
  const autoItems = resolveBackfillDraftItems({
    draft: nextBase,
    materials: params.materials,
    settings: params.settings,
  });
  return {
    ...nextBase,
    items: autoItems,
  };
}

export type BulkSaveBlockReason =
  | 'missingApartment'
  | 'missingDate'
  | 'missingServiceType'
  | 'dateUncertain'
  | 'possibleDuplicate'
  | 'aiUnconfirmed';

export interface BulkSaveReviewEntry {
  draft: BackfillDraft;
  reasons: BulkSaveBlockReason[];
}

export interface BulkSaveEligibilitySummary {
  /** Các nháp ĐỦ ĐIỀU KIỆN cho "Lưu tất cả nháp đủ thông tin" */
  eligible: BackfillDraft[];
  /** Các nháp pending cần chủ app xem từng cái kèm lý do */
  needManualReview: BulkSaveReviewEntry[];
  reasonCounts: Record<BulkSaveBlockReason, number>;
  /** Dòng tóm tắt lý do tiếng Việt để hiện ngay trên hộp xác nhận */
  reasonLines: string[];
}

/**
 * Siết quy tắc "Lưu tất cả nháp đủ thông tin" (Vá 6C.2):
 * CHỈ cho phép lưu hàng loạt khi nháp có ĐỦ căn + ngày + loại việc VÀ KHÔNG có bất kỳ cờ nào trong:
 *  - "Ngày không chắc" (`dateUncertain`)
 *  - "Có thể đã nhập" (`possibleDuplicate`)
 *  - Loại việc do AI đọc mà chủ app chưa xác nhận (`serviceTypeSource !== 'manual'`)
 */
export function getBulkSaveBlockReasons(draft: BackfillDraft): BulkSaveBlockReason[] {
  const reasons: BulkSaveBlockReason[] = [];
  if (!draft.matchedApartmentId) reasons.push('missingApartment');
  if (!draft.dateISO || !/^\d{4}-\d{2}-\d{2}$/.test(draft.dateISO)) {
    reasons.push('missingDate');
  }
  if (!draft.serviceTypes || draft.serviceTypes.length === 0) {
    reasons.push('missingServiceType');
  } else if (getEffectiveServiceSource(draft) !== 'manual') {
    reasons.push('aiUnconfirmed');
  }
  if (draft.dateUncertain) reasons.push('dateUncertain');
  if (draft.possibleDuplicate) reasons.push('possibleDuplicate');
  return reasons;
}

export function isDraftEligibleForBulkSave(draft: BackfillDraft): boolean {
  if (draft.status !== 'pending') return false;
  return getBulkSaveBlockReasons(draft).length === 0;
}

export function summarizeBulkSaveEligibility(drafts: BackfillDraft[]): BulkSaveEligibilitySummary {
  const eligible: BackfillDraft[] = [];
  const needManualReview: BulkSaveReviewEntry[] = [];
  const reasonCounts: Record<BulkSaveBlockReason, number> = {
    missingApartment: 0,
    missingDate: 0,
    missingServiceType: 0,
    dateUncertain: 0,
    possibleDuplicate: 0,
    aiUnconfirmed: 0,
  };

  for (const d of drafts) {
    if (d.status !== 'pending') continue;
    const reasons = getBulkSaveBlockReasons(d);
    if (reasons.length === 0) {
      eligible.push(d);
    } else {
      needManualReview.push({ draft: d, reasons });
      for (const r of reasons) {
        reasonCounts[r]++;
      }
    }
  }

  const labelMap: Record<BulkSaveBlockReason, string> = {
    missingServiceType: 'chưa chọn loại việc',
    aiUnconfirmed: 'loại việc AI đọc chưa xác nhận',
    missingApartment: 'chưa gắn căn hộ',
    missingDate: 'chưa có ngày',
    dateUncertain: 'ngày không chắc',
    possibleDuplicate: 'có thể đã nhập (nghi trùng)',
  };

  const reasonLines: string[] = [];
  (
    [
      'missingServiceType',
      'aiUnconfirmed',
      'dateUncertain',
      'possibleDuplicate',
      'missingApartment',
      'missingDate',
    ] as BulkSaveBlockReason[]
  ).forEach((key) => {
    const cnt = reasonCounts[key];
    if (cnt > 0) {
      reasonLines.push(`${cnt} nháp ${labelMap[key]}`);
    }
  });

  return {
    eligible,
    needManualReview,
    reasonCounts,
    reasonLines,
  };
}

/** Tự điền vật tư mặc định 6B.2 cho nháp CHỈ SAU KHI loại việc Thay lõi đã được chọn */
export function resolveBackfillDraftItems(params: {
  draft: BackfillDraft;
  materials: Material[];
  settings: AppSettings;
}): JobItem[] {
  if (params.draft.items && params.draft.items.length > 0) {
    return params.draft.items;
  }
  if (!params.draft.serviceTypes || !params.draft.serviceTypes.includes('thay_loi')) {
    return [];
  }

  const out: JobItem[] = [];
  const groups =
    params.draft.coreGroupsReplaced.length > 0
      ? params.draft.coreGroupsReplaced
      : (['loi_tho'] as CoreGroup[]);

  for (const cg of groups) {
    if (cg === 'loi_tho' || cg === 'loi_ro') {
      const built = buildDefaultJobItemForCoreGroup({
        coreGroup: cg,
        materials: params.materials,
        settings: params.settings,
      });
      if (built) out.push(built);
    }
  }
  return out;
}

/**
 * Xây dựng 1 bản ghi `Job` thật từ `BackfillDraft` tuân thủ ĐỦ 100% quy tắc Chặng 6C.2:
 * - `isBackfill: true`, `status: 'da_xong'`.
 * - Thanh toán mặc định ĐÃ THU: khớp giao dịch ngân hàng -> `da_chuyen_khoan` (đúng ngày & số tiền đó),
 *   không khớp -> `da_thu_tien_mat`. KHÔNG áp dụng mặc định `chua_thu` của 6B.1! (Vẫn tôn trọng nếu user chủ động đổi tay).
 * - Kho: mặc định `inventoryTracked: false` (KHÔNG trừ kho), chỉ trừ khi `draft.deductInventory === true`.
 * - Hoa hồng: vẫn tính nếu có người giới thiệu, kèm cờ `hasReferrerWarning: true` để kiểm tra trước đối soát.
 */
export function buildRealJobFromBackfillDraft(params: {
  draft: BackfillDraft;
  apartment: Apartment;
  machine?: Machine;
  contact?: Contact;
  materials: Material[];
  referrers: Referrer[];
  settings: AppSettings;
  deviceId: string;
  nowISO?: string;
  idGenerator?: () => string;
}): { job: Job; hasReferrerWarning: boolean } {
  const { draft, apartment, machine, contact, materials, referrers, settings, deviceId } = params;
  const nowISO = params.nowISO ?? new Date().toISOString();
  const genId = params.idGenerator ?? newUUID;

  const items = resolveBackfillDraftItems({ draft, materials, settings });
  const totalCost = items.reduce(
    (sum, it) => sum + Math.round((it.importPrice || 0) * Math.max(1, it.quantity || 1)),
    0
  );
  const totalRefPrice = items.reduce(
    (sum, it) => sum + Math.round((it.refPrice || 0) * Math.max(1, it.quantity || 1)),
    0
  );

  const collectedAmount = Math.max(0, Math.round(Number(draft.collectedAmount) || 0));
  const execDate = draft.dateISO || nowISO.slice(0, 10);

  // Thanh toán mặc định ĐÃ THU (đúng ngày & tiền ngân hàng nếu khớp)
  let paymentStatus: PaymentStatus = draft.paymentStatus;
  if (!paymentStatus) {
    paymentStatus = draft.bankTransaction ? 'da_chuyen_khoan' : 'da_thu_tien_mat';
  }
  const paidDate = draft.bankTransaction?.dateISO || draft.paidDate || execDate;

  let payments: PaymentEntry[] | undefined;
  let paidAmount = 0;

  if (paymentStatus === 'da_chuyen_khoan' || paymentStatus === 'da_thu_tien_mat') {
    paidAmount = collectedAmount;
    if (collectedAmount > 0) {
      payments = [
        {
          id: genId(),
          amount: draft.bankTransaction?.amount ?? collectedAmount,
          date: paidDate,
          method: paymentStatus === 'da_chuyen_khoan' ? 'chuyen_khoan' : 'tien_mat',
          source: 'manual',
          note: draft.paymentNote || (draft.bankTransaction ? 'Khớp sao kê nhập bù' : 'Nhập bù việc cũ'),
          createdAt: nowISO,
          updatedAt: nowISO,
          deviceId,
          deleted: false,
        },
      ];
    }
  } else if (paymentStatus === 'chua_thu') {
    paidAmount = 0;
    payments = [];
  } else {
    // thu_mot_phan (nếu user chủ động chỉnh tay)
    paidAmount = 0;
    payments = [];
  }

  // Hoa hồng: vẫn tính nếu có người giới thiệu (nhưng báo cảnh báo kiểm tra trước đối soát)
  const referrerId = draft.referrerId || apartment.defaultReferrerId || contact?.referrerId;
  const referrer = referrerId ? referrers.find((r) => !r.deleted && r.id === referrerId) : undefined;
  const commissionAmount = referrer
    ? computeCommissionAmount({ referrer, collectedAmount, settings })
    : 0;
  const profit = collectedAmount - totalCost - commissionAmount;

  const job: Job = {
    id: genId(),
    contactDate: execDate,
    executionDate: execDate,
    apartmentId: apartment.id,
    machineId: machine?.id || draft.matchedMachineId,
    contactId: contact?.id || draft.matchedContactId || apartment.currentTenantContactId || apartment.ownerContactId || '',
    serviceTypes: draft.serviceTypes.length > 0 ? draft.serviceTypes : ['thay_loi'],
    items,
    totalCost,
    totalRefPrice,
    collectedAmount,
    referrerId: referrer?.id,
    commissionAmount,
    commissionStatus: commissionAmount > 0 ? 'chua_tra' : undefined,
    profit,
    status: 'da_xong',
    coreGroupsReplaced: draft.coreGroupsReplaced,
    notes: [draft.notes, draft.zaloSummary ? `[Zalo] ${draft.zaloSummary}` : '']
      .filter(Boolean)
      .join(' | ') || undefined,
    inventoryTracked: Boolean(draft.deductInventory),
    paymentStatus,
    payments,
    paidAmount,
    paidDate: paidAmount > 0 ? paidDate : undefined,
    paymentNote: draft.paymentNote,
    tdsFeed: draft.tdsFeed,
    tdsAfterRo: draft.tdsAfterRo,
    tdsAfterFunctional: draft.tdsAfterFunctional,
    isBackfill: true,
    createdAt: nowISO,
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };

  return {
    job,
    hasReferrerWarning: Boolean(referrer && commissionAmount > 0),
  };
}

// =========================================================================
// 9. TÓM TẮT TÁC ĐỘNG HẠN THAY LÕI (dueEngine) SAU KHI LƯU ĐỢT NHẬP BÙ
// =========================================================================

export interface BackfillSaveSummary {
  savedCount: number;
  apartmentsDueChangedCount: number;
  apartmentsNowOverdueCount: number;
  referrerWarningCount: number;
  deductedInventoryCount: number;
}

/**
 * So sánh kết quả `dueEngine.evaluateMachineCoreDue` TRƯỚC và SAU khi thêm các việc nhập bù
 * để báo cáo chính xác: bao nhiêu căn đổi hạn thay lõi, bao nhiêu căn hiện giờ đã quá hạn.
 */
export function computeBackfillDueImpact(params: {
  machines: Machine[];
  jobsBefore: Job[];
  addedJobs: Job[];
  settings: AppSettings;
  todayISO: string;
}): { apartmentsDueChangedCount: number; apartmentsNowOverdueCount: number } {
  const { machines, jobsBefore, addedJobs, settings, todayISO } = params;
  const jobsAfter = [...jobsBefore, ...addedJobs];
  const touchedAptIds = new Set(addedJobs.map((j) => j.apartmentId));

  const changedAptIds = new Set<string>();
  const overdueAptIds = new Set<string>();

  for (const machine of machines) {
    if (machine.deleted || !touchedAptIds.has(machine.apartmentId)) continue;
    const mBefore = jobsBefore.filter((j) => !j.deleted && j.machineId === machine.id);
    const mAfter = jobsAfter.filter((j) => !j.deleted && j.machineId === machine.id);

    for (const cg of ALL_CORE_GROUPS) {
      const evBefore = evaluateMachineCoreDue({
        machine,
        coreGroup: cg,
        machineJobs: mBefore,
        settings,
        today: todayISO,
      });
      const evAfter = evaluateMachineCoreDue({
        machine,
        coreGroup: cg,
        machineJobs: mAfter,
        settings,
        today: todayISO,
      });

      if (evBefore.dueDate !== evAfter.dueDate || evBefore.baseDate !== evAfter.baseDate) {
        changedAptIds.add(machine.apartmentId);
      }
      if (evAfter.bucket === 'qua_han') {
        overdueAptIds.add(machine.apartmentId);
      }
    }
  }

  return {
    apartmentsDueChangedCount: changedAptIds.size,
    apartmentsNowOverdueCount: overdueAptIds.size,
  };
}
