import type {
  AppSettings,
  CoreGroup,
  JobItem,
  Material,
  ServicePackage,
} from '../types/models.ts';
import { getDefaultUnitForGroup, getPackageComponents } from './inventoryEngine.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';

export type DefaultCoreSlot = 'loi_tho' | 'loi_ro';

export interface FuzzyMatchResult {
  status: 'matched' | 'ambiguous' | 'not_found';
  material?: Material;
  candidates: Material[];
}

export interface ResolvedDefaultCoreMaterial {
  coreGroup: DefaultCoreSlot;
  material: Material;
  quantity: number;
  unit: string;
  source: 'settings' | 'auto_matched';
  /** Giải thích ngắn tại sao chọn số lượng này (bộ=1 vs cái/lõi=3) */
  quantityReason: string;
}

const TOKEN_TYPO_CANONICAL: Record<string, string> = {
  dou: 'duo',
  duo: 'duo',
  filmtech: 'filmtec',
  filmtec: 'filmtec',
  fimltec: 'filmtec',
  karophy: 'karofi',
  karofi: 'karofi',
  kagaroo: 'kangaroo',
  kangaroo: 'kangaroo',
};

const FILLER_TOKENS = new Set(['loi', 'bo', 'mang', 'thuong', 'may', 'loc', 'cum']);

function normalizeTokens(raw: string): string[] {
  const cleaned = stripVietnameseAccents(raw || '')
    .toLowerCase()
    // Tách "123" thành "1 2 3" để "Karofi Duo 123" ~ "lõi 1,2,3 karofi duo" ~ "Karofi thường Duo 1-2-3"
    .replace(/\b123\b/g, '1 2 3')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!cleaned) return [];
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => TOKEN_TYPO_CANONICAL[t] ?? t);
}

/** Khoảng cách Levenshtein rút gọn (chỉ cần biết <= maxDist để bắt lỗi chính tả nhẹ) */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[b.length];
}

function tokenFuzzyMatch(queryTok: string, candTokens: string[]): boolean {
  if (candTokens.includes(queryTok)) return true;
  if (queryTok.length < 3) return false;
  return candTokens.some((ct) => ct.length >= 3 && levenshtein(queryTok, ct) <= 1);
}

/**
 * Tìm vật tư trong danh mục theo tên gần đúng (bỏ dấu, chấp nhận sai chính tả nhẹ như "dou"/"duo", "Filmtech"/"Filmtec").
 * QUY TẮC AN TOÀN (Chặng 6B.2 mục 5):
 * - Chỉ trả về `matched` khi tìm thấy DUY NHẤT 1 vật tư phù hợp.
 * - Nếu thấy 0 hoặc nhiều hơn 1 kết quả -> KHÔNG tự tạo mới, KHÔNG tự đoán bừa; trả `not_found` / `ambiguous` để tạm để trống mặc định!
 */
export function findUniqueMaterialByFuzzyQuery(params: {
  query: string;
  materials: Material[];
  preferredGroup?: CoreGroup;
}): FuzzyMatchResult {
  const active = params.materials.filter((m) => !m.deleted && m.active);
  const rawTokens = normalizeTokens(params.query);
  // Bỏ từ chung chung ("loi", "bo", "mang", "thuong", "may"...) khi khớp để
  // "lõi 1,2,3 karofi duo" ~ "Karofi thường Duo 1-2-3" và "lõi Ro Mỹ filmtech" ~ "RO Mỹ Filmtec"
  const coreTokens = rawTokens.filter((t) => !FILLER_TOKENS.has(t));
  const tokensToUse = coreTokens.length > 0 ? coreTokens : rawTokens;
  if (tokensToUse.length === 0) {
    return { status: 'not_found', candidates: [] };
  }

  const runSearch = (pool: Material[]): Material[] =>
    pool.filter((m) => {
      const mTokens = normalizeTokens(m.name);
      return tokensToUse.every((qt) => tokenFuzzyMatch(qt, mTokens));
    });

  // Ưu tiên tìm trong đúng nhóm lõi trước; nếu không thấy trong nhóm đó (vd vật tư nhập từ Sheet 3 Excel nằm ở phu_kien),
  // tự tìm tiếp trên toàn bộ danh mục đang dùng (vẫn giữ quy tắc chỉ nhận khi khớp DUY NHẤT 1 món!).
  let matched: Material[] = [];
  if (params.preferredGroup) {
    const groupPool = active.filter((m) => m.group === params.preferredGroup);
    matched = runSearch(groupPool);
  }
  if (matched.length === 0) {
    matched = runSearch(active);
  }

  if (matched.length === 1) {
    return { status: 'matched', material: matched[0], candidates: matched };
  }
  if (matched.length > 1) {
    return { status: 'ambiguous', candidates: matched };
  }
  return { status: 'not_found', candidates: [] };
}

/**
 * Xác định số lượng mặc định dựa trên đơn vị tính của vật tư trong danh mục:
 * - Thay 3 lõi thô: đơn vị "bộ" -> 1 (trọn bộ 3 lõi 1-2-3); đơn vị "cái" / "lõi" -> 3.
 * - Thay lõi RO: 1.
 */
export function computeDefaultCoreQuantity(
  coreGroup: DefaultCoreSlot,
  material: Pick<Material, 'group' | 'unit' | 'name'>,
  overrideQty?: number
): { quantity: number; unit: string; reason: string } {
  const unit = (material.unit || getDefaultUnitForGroup(material.group)).trim();
  const unitNorm = stripVietnameseAccents(unit).toLowerCase();

  if (typeof overrideQty === 'number' && Number.isFinite(overrideQty) && overrideQty > 0) {
    return {
      quantity: Math.round(overrideQty),
      unit,
      reason: `Theo số lượng cấu hình riêng (${Math.round(overrideQty)} ${unit})`,
    };
  }

  if (coreGroup === 'loi_ro') {
    return {
      quantity: 1,
      unit,
      reason: `Màng RO thay 1 ${unit}/lần`,
    };
  }

  // Thay 3 lõi thô
  if (
    unitNorm.includes('bo') ||
    unitNorm.includes('set') ||
    unitNorm.includes('combo')
  ) {
    return {
      quantity: 1,
      unit,
      reason: `Đơn vị "${unit}" là trọn bộ 3 lõi thô 1-2-3 → SL = 1`,
    };
  }

  if (
    unitNorm.includes('cai') ||
    unitNorm.includes('loi') ||
    unitNorm.includes('cay') ||
    unitNorm.includes('chiec')
  ) {
    return {
      quantity: 3,
      unit,
      reason: `Đơn vị lẻ "${unit}" nên thay 3 lõi thô → SL = 3`,
    };
  }

  return {
    quantity: 1,
    unit,
    reason: `Mặc định 1 ${unit}`,
  };
}

/**
 * NGUỒN DUY NHẤT lấy vật tư mặc định cho "Thay 3 lõi thô" (`loi_tho`) và "Thay lõi RO" (`loi_ro`).
 * Mọi màn hình (Form việc, Đồ cần mang hôm nay, Chẩn đoán sự cố, Dự báo kho, Cài đặt) đều đọc từ đây!
 */
export function resolveDefaultMaterialForCoreGroup(params: {
  coreGroup: DefaultCoreSlot;
  materials: Material[];
  settings?: Pick<AppSettings, 'defaultCoreMaterials'>;
}): ResolvedDefaultCoreMaterial | null {
  const { coreGroup, materials, settings } = params;
  const activeMats = materials.filter((m) => !m.deleted && m.active);
  const cfg = settings?.defaultCoreMaterials;

  const configuredId = coreGroup === 'loi_tho' ? cfg?.loiThoMaterialId : cfg?.loiRoMaterialId;
  const configuredQty = coreGroup === 'loi_tho' ? cfg?.loiThoQty : cfg?.loiRoQty;

  // Chủ app chủ động chọn "Không dùng mặc định" (chuỗi rỗng '')
  if (configuredId === '') {
    return null;
  }

  // Chủ app đã cấu hình 1 vật tư cụ thể trong Cài đặt
  if (configuredId) {
    const found = activeMats.find((m) => m.id === configuredId);
    if (found) {
      const q = computeDefaultCoreQuantity(coreGroup, found, configuredQty);
      return {
        coreGroup,
        material: found,
        quantity: q.quantity,
        unit: q.unit,
        source: 'settings',
        quantityReason: q.reason,
      };
    }
  }

  // Chưa cấu hình tay -> tự khớp duy nhất theo quy ước 6B.2 (không tự tạo mới nếu thiếu hoặc trùng nhiều)
  const defaultQuery = coreGroup === 'loi_tho' ? 'Lõi Karofi Duo' : 'RO Mỹ Filmtec';
  const fuzzy = findUniqueMaterialByFuzzyQuery({
    query: defaultQuery,
    materials: activeMats,
    preferredGroup: coreGroup,
  });

  if (fuzzy.status !== 'matched' || !fuzzy.material) {
    return null;
  }

  const q = computeDefaultCoreQuantity(coreGroup, fuzzy.material, configuredQty);
  return {
    coreGroup,
    material: fuzzy.material,
    quantity: q.quantity,
    unit: q.unit,
    source: 'auto_matched',
    quantityReason: q.reason,
  };
}

/** Kiểm tra trạng thái khớp tự động của cả 2 vật tư mặc định (dùng hiển thị ở Cài đặt & báo cáo) */
export function inspectAutoDefaultCoreMaterials(materials: Material[]): {
  loiTho: FuzzyMatchResult;
  loiRo: FuzzyMatchResult;
} {
  return {
    loiTho: findUniqueMaterialByFuzzyQuery({
      query: 'Lõi Karofi Duo',
      materials,
      preferredGroup: 'loi_tho',
    }),
    loiRo: findUniqueMaterialByFuzzyQuery({
      query: 'RO Mỹ Filmtec',
      materials,
      preferredGroup: 'loi_ro',
    }),
  };
}

/** Tạo sẵn 1 dòng `JobItem` từ vật tư mặc định (dùng điền sẵn vào form tạo việc mới, vẫn đổi tay được) */
export function buildDefaultJobItemForCoreGroup(params: {
  coreGroup: DefaultCoreSlot;
  materials: Material[];
  avgCostByMaterial?: Map<string, number>;
  settings?: Pick<AppSettings, 'defaultCoreMaterials'>;
}): JobItem | null {
  const resolved = resolveDefaultMaterialForCoreGroup({
    coreGroup: params.coreGroup,
    materials: params.materials,
    settings: params.settings,
  });
  if (!resolved) return null;

  const m = resolved.material;
  const avg = params.avgCostByMaterial?.get(m.id);
  const unitCost = avg && avg > 0 ? avg : m.importPrice;

  return {
    materialId: m.id,
    name: m.name,
    group: m.group,
    quantity: resolved.quantity,
    importPrice: unitCost,
    refPrice: m.refPrice,
    missingImportPrice: m.missingImportPrice,
  };
}

/**
 * Xác định xem 1 gói mẫu có đại diện cho gói thay lõi mặc định ("Thay 3 lõi thô" / "Thay lõi RO")
 * để lấy vật tư từ CÙNG NGUỒN `defaultCoreMaterials` hay không.
 * Nếu chủ app đã tự chỉnh gói thành nhiều dòng vật tư (>= 2 món) -> tôn trọng đúng danh sách thành phần của gói!
 */
export function getPackageDefaultCoreSlot(
  pkg: Pick<ServicePackage, 'id' | 'name' | 'isFullSet' | 'components' | 'defaultMaterialIds'>
): DefaultCoreSlot | null {
  if (pkg.isFullSet) return null;
  const comps = getPackageComponents(pkg);
  if (comps.length >= 2) return null;
  if (pkg.id === 'pkg_3_loi_tho_thuong') return 'loi_tho';
  if (pkg.id === 'pkg_thay_loi_ro') return 'loi_ro';
  return null;
}

/**
 * NGUỒN DUY NHẤT dựng danh sách `JobItem[]` khi áp dụng 1 Gói mẫu vào công việc (Chặng 6D.1):
 * - Gói "Thay 3 lõi thô" & "Thay lõi RO" lấy từ cùng nguồn `defaultCoreMaterials` (như chip lõi ở form việc).
 * - Các gói khác (kể cả gói nhiều dòng vật tư tự tạo) lấy ĐỦ toàn bộ thành phần & số lượng (cộng dồn nếu trùng materialId).
 */
export function buildJobItemsForPackage(params: {
  pkg: ServicePackage;
  materials: Material[];
  avgCostByMaterial?: Map<string, number>;
  settings?: Pick<AppSettings, 'defaultCoreMaterials'>;
}): {
  items: JobItem[];
  coreGroups: CoreGroup[];
  missingDefaultCore?: DefaultCoreSlot;
} {
  const { pkg, materials, avgCostByMaterial, settings } = params;
  const defaultSlot = getPackageDefaultCoreSlot(pkg);

  if (defaultSlot) {
    const built = buildDefaultJobItemForCoreGroup({
      coreGroup: defaultSlot,
      materials,
      avgCostByMaterial,
      settings,
    });
    if (built) {
      return {
        items: [built],
        coreGroups: [defaultSlot],
      };
    }
    return {
      items: [],
      coreGroups: [defaultSlot],
      missingDefaultCore: defaultSlot,
    };
  }

  const matMap = new Map(materials.filter((m) => !m.deleted).map((m) => [m.id, m]));
  const itemsByMatId = new Map<string, JobItem>();
  const coreGroups = new Set<CoreGroup>();

  for (const comp of getPackageComponents(pkg)) {
    const m = matMap.get(comp.materialId);
    if (!m) continue;
    const qty = Math.max(1, Math.round(Number(comp.quantity) || 1));
    const existing = itemsByMatId.get(m.id);
    if (existing) {
      existing.quantity += qty;
    } else {
      const effectiveImport = avgCostByMaterial?.get(m.id) || m.importPrice;
      itemsByMatId.set(m.id, {
        materialId: m.id,
        name: m.name,
        group: m.group,
        quantity: qty,
        importPrice: effectiveImport,
        refPrice: m.refPrice,
        missingImportPrice: effectiveImport <= 0 && m.missingImportPrice,
      });
    }
    if (m.group === 'loi_tho' || m.group === 'loi_ro' || m.group === 'cum_chuc_nang') {
      coreGroups.add(m.group);
    }
  }

  return {
    items: Array.from(itemsByMatId.values()),
    coreGroups: Array.from(coreGroups),
  };
}

/** Tóm tắt ngắn gọn vật tư mặc định đang dùng để đưa vào prompt AI (Chẩn đoán sự cố / Dự báo nhập kho) */
export function formatDefaultCoreMaterialsForPrompt(params: {
  materials: Material[];
  settings?: Pick<AppSettings, 'defaultCoreMaterials'>;
}): string {
  const tho = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_tho',
    materials: params.materials,
    settings: params.settings,
  });
  const ro = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_ro',
    materials: params.materials,
    settings: params.settings,
  });
  const lines: string[] = [];
  if (tho) {
    lines.push(
      `- Thay 3 lõi thô mặc định: id="${tho.material.id}" | tên="${tho.material.name}" (SL mặc định: ${tho.quantity} ${tho.unit})`
    );
  }
  if (ro) {
    lines.push(
      `- Thay lõi RO mặc định: id="${ro.material.id}" | tên="${ro.material.name}" (SL mặc định: ${ro.quantity} ${ro.unit})`
    );
  }
  return lines.join('\n');
}
