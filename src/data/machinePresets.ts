import type { Machine, MachineType } from '../types/models.ts';

export const MACHINE_BRAND_CHIPS = [
  'Karofi',
  'Kangaroo',
  'Sunhouse',
  'Mutosi',
  'Hòa Phát',
  'Livotec',
  'Khác',
] as const;

export const ALL_MACHINE_TYPES: MachineType[] = [
  'ro_de_gam',
  'ro_co_tu',
  'nong_nguoi',
  'nong_lanh',
  'ion_kiem',
  'nano_uf',
  'loc_tong',
  'khac',
];

export const MACHINE_TYPE_LABEL_MAP: Record<MachineType, string> = {
  ro_de_gam: 'RO để gầm',
  ro_co_tu: 'RO có tủ',
  nong_nguoi: 'Nóng nguội',
  nong_lanh: 'Nóng lạnh',
  ion_kiem: 'ION kiềm',
  nano_uf: 'Nano UF',
  loc_tong: 'Lọc tổng',
  khac: 'Khác',
};

export interface MachineModelPreset {
  model: string;
  brand: string;
  machineType: MachineType;
  coreCount?: number;
}

/**
 * Danh sách gợi ý model phổ biến (CHỈ gồm tên model, hãng và loại máy tương ứng — không chứa giá).
 */
export const MACHINE_MODEL_PRESETS: MachineModelPreset[] = [
  // RO để gầm
  { model: 'MP-U1368', brand: 'Mutosi', machineType: 'ro_de_gam', coreCount: 10 },
  { model: 'SHA8878KV', brand: 'Sunhouse', machineType: 'ro_de_gam', coreCount: 8 },
  { model: 'KGRP12K', brand: 'Kangaroo', machineType: 'ro_de_gam', coreCount: 12 },
  { model: 'KAQ-U50K', brand: 'Karofi', machineType: 'ro_de_gam' },
  { model: 'KAQ-U03 PRO', brand: 'Karofi', machineType: 'ro_de_gam' },
  { model: 'KAQ-U05 PRO', brand: 'Karofi', machineType: 'ro_de_gam' },
  { model: 'KAQ-U95 PRO', brand: 'Karofi', machineType: 'ro_de_gam' },
  { model: 'KAQ-U65', brand: 'Karofi', machineType: 'ro_de_gam' },
  { model: 'KAQ-U98', brand: 'Karofi', machineType: 'ro_de_gam' },
  // RO có tủ
  { model: 'MP-S68', brand: 'Mutosi', machineType: 'ro_co_tu' },
  { model: 'KG116I', brand: 'Kangaroo', machineType: 'ro_co_tu' },
  { model: 'LIVOTEC 606S', brand: 'Livotec', machineType: 'ro_co_tu' },
  { model: 'KAQ-D36', brand: 'Karofi', machineType: 'ro_co_tu' },
  { model: 'KAQ-D36S', brand: 'Karofi', machineType: 'ro_co_tu' },
  // Nóng nguội
  { model: 'LIVOTEC 615', brand: 'Livotec', machineType: 'nong_nguoi' },
  { model: 'KAH-D10', brand: 'Karofi', machineType: 'nong_nguoi' },
  { model: 'KAH-D18', brand: 'Karofi', machineType: 'nong_nguoi' },
  { model: 'SHA76217CK', brand: 'Sunhouse', machineType: 'nong_nguoi', coreCount: 9 },
  // Nóng lạnh
  { model: 'HCV-208RO', brand: 'Karofi', machineType: 'nong_lanh' },
  { model: 'KAD-M55', brand: 'Karofi', machineType: 'nong_lanh' },
  { model: 'KAD-M68', brand: 'Karofi', machineType: 'nong_lanh' },
  { model: 'KAD-D66S PRO', brand: 'Karofi', machineType: 'nong_lanh' },
  { model: 'LIVOTEC 628S', brand: 'Livotec', machineType: 'nong_lanh' },
  { model: 'LIVOTEC 630S', brand: 'Livotec', machineType: 'nong_lanh' },
  { model: 'KGA17', brand: 'Kangaroo', machineType: 'nong_lanh' },
  { model: 'MP-S68HC', brand: 'Mutosi', machineType: 'nong_lanh' },
  { model: 'SHA76624KL', brand: 'Sunhouse', machineType: 'nong_lanh' },
];

export function isUnknownBrandValue(brand?: string | null): boolean {
  const b = (brand || '').trim().toLowerCase();
  return !b || b === 'chưa rõ hãng' || b === 'chua ro hang' || b === 'chưa rõ';
}

/** Máy thiếu hãng HOẶC thiếu loại máy → tính vào nhóm "Bổ sung dần" */
export function isMachineMissingBrandOrType(
  m?: Pick<Machine, 'brand' | 'machineType'> | null
): boolean {
  if (!m) return true;
  return isUnknownBrandValue(m.brand) || !m.machineType;
}

/** Máy thiếu hãng / loại / model trong form việc → hiện khung vàng "Máy chưa rõ thông tin" */
export function isMachineIncompleteForForm(
  m?: Pick<Machine, 'brand' | 'machineType' | 'model'> | null
): boolean {
  if (!m) return true;
  return isUnknownBrandValue(m.brand) || !m.machineType || !m.model?.trim();
}

/**
 * Hiển thị tên máy chuẩn gọn gàng, ví dụ:
 * - "Karofi KAQ-U95 PRO – RO để gầm"
 * - "Karofi – RO có tủ"
 * - "Chưa rõ hãng"
 */
export function formatMachineDisplayName(
  m?: Pick<Machine, 'brand' | 'model' | 'machineType'> | null
): string {
  if (!m) return 'Chưa rõ hãng';
  const brand = (m.brand || '').trim() || 'Chưa rõ hãng';
  const model = (m.model || '').trim();
  const typeLabel = m.machineType ? MACHINE_TYPE_LABEL_MAP[m.machineType] : '';

  const mainPart =
    model && !isUnknownBrandValue(brand)
      ? `${brand} ${model}`
      : model && isUnknownBrandValue(brand)
        ? model
        : brand;

  return typeLabel ? `${mainPart} – ${typeLabel}` : mainPart;
}

function compactModelKey(s: string): string {
  return s.toUpperCase().replace(/[\s\-_.]+/g, '');
}

/** Lọc gợi ý model theo chuỗi người dùng đang gõ */
export function filterMachineModelPresets(query: string): MachineModelPreset[] {
  const q = query.trim();
  if (!q) return MACHINE_MODEL_PRESETS;
  const qCompact = compactModelKey(q);
  const qUpper = q.toUpperCase();
  return MACHINE_MODEL_PRESETS.filter(
    (p) => p.model.toUpperCase().includes(qUpper) || compactModelKey(p.model).includes(qCompact)
  );
}

/** Tìm preset khớp chính xác model */
export function findMachineModelPreset(model: string): MachineModelPreset | undefined {
  const key = compactModelKey(model.trim());
  if (!key) return undefined;
  return MACHINE_MODEL_PRESETS.find((p) => compactModelKey(p.model) === key);
}
