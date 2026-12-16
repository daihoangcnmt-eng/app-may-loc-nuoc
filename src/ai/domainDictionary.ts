import type {
  AiFeatureKey,
  AiLearningExample,
  Apartment,
  BusinessProfile,
  Contact,
  MachineProduct,
  Material,
  MaterialAlias,
  ServicePackage,
  StockAudit,
  StockMovement,
  TroubleshootingLog,
} from '../types/models.ts';
import { MACHINE_MODEL_PRESETS } from '../data/machinePresets.ts';
import { formatMoney, SOURCE_LABELS } from '../utils/format.ts';
import { computeInventorySnapshot } from '../utils/inventoryEngine.ts';

export interface DomainContextInput {
  materials?: Material[];
  aliases?: MaterialAlias[];
  packages?: ServicePackage[];
  machineProducts?: MachineProduct[];
  apartments?: Apartment[];
  contacts?: Contact[];
  stockMovements?: StockMovement[];
  stockAudits?: StockAudit[];
  troubleshootingLogs?: TroubleshootingLog[];
  businessProfile?: BusinessProfile;
  learningExamples?: AiLearningExample[];
  todayISO: string;
}

/**
 * Nguyên tắc #7: Rút trích tối đa 20 ví dụ học từ chỗ chủ app đã sửa gần nhất cho đúng tính năng đó.
 */
export function formatLearningExamplesForPrompt(
  feature: AiFeatureKey,
  examples?: AiLearningExample[]
): string {
  const relevant = (examples ?? [])
    .filter((e) => !e.deleted && e.feature === feature)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, 20);
  if (relevant.length === 0) return '';

  const lines = relevant.map(
    (e, idx) => `${idx + 1}. Đầu vào: "${e.inputSummary}" => Kết quả đúng: ${e.correctedOutput}`
  );
  return `\nVÍ DỤ CHỦ APP ĐÃ SỬA TRƯỚC ĐÓ (HÃY HỌC THEO):\n${lines.join('\n')}`;
}

/**
 * Nguyên tắc #6 & #9 (Từ điển nghề gọn, đúng việc):
 * Chỉ đưa đúng lát cắt dữ liệu cần thiết cho từng tính năng để tiết kiệm token, nhanh & chính xác.
 */
export function buildDomainDictionarySlice(
  feature: AiFeatureKey,
  input: DomainContextInput
): string {
  const parts: string[] = [];

  // Hồ sơ chủ app (cho tính năng giao tiếp khách & phiếu dịch vụ)
  if (
    input.businessProfile &&
    (feature === 'message_rewrite' ||
      feature === 'customer_chat_reader' ||
      feature === 'receipt_comment' ||
      feature === 'care_message_composer')
  ) {
    const bp = input.businessProfile;
    const profLines = [
      bp.displayName ? `Tên thợ/shop: ${bp.displayName}` : '',
      bp.phone ? `SĐT: ${bp.phone}` : '',
      bp.serviceArea ? `Khu vực: ${bp.serviceArea}` : '',
      bp.shortBio ? `Giới thiệu: ${bp.shortBio}` : '',
      bp.defaultTone ? `Giọng văn mặc định: ${bp.defaultTone}` : '',
    ].filter(Boolean);
    if (profLines.length) {
      parts.push(`HỒ SƠ CHỦ APP:\n- ${profLines.join('\n- ')}`);
    }
  }

  // Dự án / tòa nhà (cho nhập liệu nhanh & đọc tin khách).
  // Chặng 7B.4 (C1): KHÔNG gửi danh sách tên/SĐT khách hàng hay mã căn trong sổ cho `customer_chat_reader`
  // vì `matchCustomerFromChat` khớp hoàn toàn cục bộ trong app sau khi AI trích xuất tin nhắn.
  if (feature === 'voice_quick_entry' || feature === 'customer_chat_reader') {
    const projects = Array.from(
      new Set((input.apartments ?? []).filter((a) => !a.deleted && a.project).map((a) => a.project.trim()))
    ).slice(0, 25);
    if (projects.length) {
      parts.push(`DỰ ÁN / TÒA NHÀ HAY LÀM: ${projects.join(', ')}`);
    }

    if (feature === 'voice_quick_entry') {
      const sampleUnits = (input.apartments ?? [])
        .filter((a) => !a.deleted && (a.normalizedUnitCode || a.unitCode))
        .slice(0, 30)
        .map((a) => `${a.normalizedUnitCode || a.unitCode} (${a.project})`);
      if (sampleUnits.length) {
        parts.push(`MỘT SỐ MÃ CĂN TRONG SỔ: ${sampleUnits.join(', ')}`);
      }

      const sampleContacts = (input.contacts ?? [])
        .filter((c) => !c.deleted && c.name)
        .slice(0, 30)
        .map((c) => `${c.name}${c.phone ? ` (${c.phone})` : ''}`);
      if (sampleContacts.length) {
        parts.push(`MỘT SỐ KHÁCH HÀNG: ${sampleContacts.join(', ')}`);
      }
    }

    parts.push(`NGUỒN KHÁCH HỢP LỆ: ${Object.entries(SOURCE_LABELS).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }

  // Vật tư + bí danh (cho hóa đơn, nhập liệu nhanh, tem lõi, đọc tin khách)
  if (
    feature === 'bill_scanner' ||
    feature === 'voice_quick_entry' ||
    feature === 'machine_label_scanner' ||
    feature === 'customer_chat_reader'
  ) {
    const mats = (input.materials ?? []).filter((m) => !m.deleted && m.active);
    const invSnap =
      feature === 'customer_chat_reader' && input.stockMovements
        ? computeInventorySnapshot({
            materials: mats,
            stockMovements: input.stockMovements,
            stockAudits: input.stockAudits,
            todayISO: input.todayISO,
          })
        : null;
    const stockByMat = new Map(invSnap?.items.map((i) => [i.material.id, i.stockQty]) ?? []);

    if (mats.length) {
      const matList = mats
        .slice(0, 50)
        .map((m) => {
          const stk = stockByMat.has(m.id) ? `, tồn=${stockByMat.get(m.id)}` : '';
          const price =
            feature === 'customer_chat_reader'
              ? `, giá tham khảo=${formatMoney(m.refPrice)}`
              : `, giá nhập=${formatMoney(m.importPrice)}`;
          return `${m.name} [${m.group}${price}${stk}]`;
        })
        .join('; ');
      parts.push(`DANH MỤC VẬT TƯ: ${matList}`);
    }

    const aliases = (input.aliases ?? []).filter((a) => !a.deleted).slice(0, 40);
    if (aliases.length && (feature === 'bill_scanner' || feature === 'voice_quick_entry')) {
      const matById = new Map(mats.map((m) => [m.id, m.name]));
      const aliasStr = aliases
        .map((a) => `"${a.aliasText}" -> "${matById.get(a.materialId) || a.materialId}"`)
        .join('; ');
      parts.push(`BÍ DANH VẬT TƯ ĐÃ HỌC: ${aliasStr}`);
    }
  }

  // Gói dịch vụ (cho nhập liệu nhanh & đọc tin khách hỏi giá)
  if (feature === 'voice_quick_entry' || feature === 'customer_chat_reader') {
    const pkgs = (input.packages ?? []).filter((p) => !p.deleted && p.active);
    if (pkgs.length) {
      parts.push(
        `GÓI DỊCH VỤ (GIÁ CHÍNH XÁC TRONG APP): ${pkgs
          .map((p) => `${p.name}: ${formatMoney(p.price)}`)
          .join('; ')}`
      );
    }
  }

  // Model máy phổ biến + Danh mục Máy bán (cho tem máy & khách hỏi mua máy)
  if (feature === 'machine_label_scanner' || feature === 'customer_chat_reader') {
    const presetModels = MACHINE_MODEL_PRESETS.map((p) => `${p.brand} ${p.model} (${p.machineType})`).join(', ');
    parts.push(`MODEL MÁY PHỔ BIẾN: ${presetModels}`);

    const prods = (input.machineProducts ?? []).filter((p) => !p.deleted && p.status === 'dang_ban');
    if (prods.length) {
      parts.push(
        `DANH MỤC MÁY ĐANG BÁN (GIÁ THẬT TRONG APP — TUYỆT ĐỐI KHÔNG BỊA GIÁ KHÁC): ${prods
          .slice(0, 30)
          .map(
            (p) =>
              `${p.brand} ${p.model} (${p.machineType}, ${p.coreCount || '?'} lõi, giá bán=${formatMoney(p.sellingPrice)}, BH=${p.warranty || 'chính hãng'})`
          )
          .join('; ')}`
      );
    }
  }

  const learningBlock = formatLearningExamplesForPrompt(feature, input.learningExamples);
  if (learningBlock) parts.push(learningBlock);

  return parts.join('\n\n');
}
