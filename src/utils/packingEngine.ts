import type {
  Apartment,
  AppSettings,
  InventoryItem,
  Job,
  Machine,
  Material,
  ReminderCycle,
  ServicePackage,
  StockAudit,
  StockMovement,
} from '../types/models.ts';
import { resolveDefaultMaterialForCoreGroup } from './defaultCoreMaterials.ts';
import { evaluateMachineCoreDue } from './dueEngine.ts';
import { formatDateVN } from './format.ts';
import { computeInventorySnapshot } from './inventoryEngine.ts';

export interface PackingListItem {
  materialId: string;
  materialName: string;
  unit: string;
  neededQty: number;
  onHandQty: number;
  shortageQty: number;
  sources: string[]; // Ví dụ: "A2.23.08 (Gói 3 lõi)", "B1.05.02 (Gợi ý sửa)"
}

export interface DailyPackingListResult {
  dateISO: string;
  scheduledJobCount: number;
  items: PackingListItem[];
  shortageItems: PackingListItem[];
  hasShortage: boolean;
}

function pickMaterialForDueCoreGroup(
  coreGroup: 'loi_tho' | 'cum_chuc_nang' | 'loi_ro',
  machine: Machine | undefined,
  materials: Material[],
  settings: AppSettings
): { material: Material; quantity: number } | undefined {
  // Chặng 6B.2: Vật tư mặc định cho lõi thô & lõi RO LUÔN lấy từ 1 nguồn duy nhất (defaultCoreMaterials.ts)
  if (coreGroup === 'loi_tho' || coreGroup === 'loi_ro') {
    const resolved = resolveDefaultMaterialForCoreGroup({
      coreGroup,
      materials,
      settings,
    });
    if (resolved) {
      return { material: resolved.material, quantity: resolved.quantity };
    }
    return undefined;
  }

  // Riêng cụm chức năng chưa có mặc định cố định -> gợi ý theo hãng máy
  const active = materials.filter((m) => !m.deleted && m.active && m.group === coreGroup);
  if (active.length === 0) return undefined;
  const brandLower = (machine?.brand || '').toLowerCase();
  if (brandLower) {
    const byBrand = active.find((m) => m.name.toLowerCase().includes(brandLower));
    if (byBrand) return { material: byBrand, quantity: 1 };
  }
  return { material: active[0], quantity: 1 };
}

/**
 * Tổng hợp "Đồ cần mang hôm nay" (100% OFFLINE — KHÔNG cần AI):
 * Nguồn dữ liệu:
 *  1. Lịch hẹn trong ngày (`scheduledDate === dateISO` và `status === 'hen'`, hoặc việc khác lên lịch ngày này)
 *  2. Vật tư đã chọn sẵn trong `job.items`
 *  3. Nếu chưa chọn `job.items` mà có `job.packageId` -> bung thành phần vật tư của gói (`components` / `defaultMaterialIds`)
 *  4. Vật tư gợi ý sửa chữa (`job.suggestedMaterialIds`)
 *  5. Nếu việc `thay_loi` chưa có vật tư/gói mà gắn `machineId` -> xem lõi đến hạn của máy qua `dueEngine`
 * Đối chiếu tồn kho thực tế từ `computeInventorySnapshot` -> báo thiếu & tạo danh sách đi mua.
 */
export function computeDailyPackingList(params: {
  dateISO: string;
  jobs: Job[];
  apartments: Apartment[];
  machines: Machine[];
  materials: Material[];
  packages: ServicePackage[];
  stockMovements: StockMovement[];
  stockAudits?: StockAudit[];
  inventory: InventoryItem[];
  reminderCycles?: ReminderCycle[];
  settings: AppSettings;
}): DailyPackingListResult {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const machineMap = new Map(params.machines.filter((m) => !m.deleted).map((m) => [m.id, m]));
  const matMap = new Map(params.materials.filter((m) => !m.deleted).map((m) => [m.id, m]));
  const pkgMap = new Map(params.packages.filter((p) => !p.deleted).map((p) => [p.id, p]));

  const stockSnap = computeInventorySnapshot({
    materials: params.materials,
    stockMovements: params.stockMovements,
    stockAudits: params.stockAudits,
    inventory: params.inventory,
    settings: params.settings,
    todayISO: params.dateISO,
  });
  const onHandMap = new Map(stockSnap.items.map((it) => [it.material.id, it.stockQty]));

  const scheduledJobs = params.jobs.filter(
    (j) =>
      !j.deleted &&
      j.status !== 'huy' &&
      j.status !== 'da_xong' &&
      j.scheduledDate === params.dateISO
  );

  const agg = new Map<
    string,
    { material: Material; neededQty: number; sources: Set<string> }
  >();

  const addNeed = (mat: Material | undefined, qty: number, sourceLabel: string) => {
    if (!mat || qty <= 0) return;
    const cur = agg.get(mat.id) ?? { material: mat, neededQty: 0, sources: new Set<string>() };
    cur.neededQty += qty;
    cur.sources.add(sourceLabel);
    agg.set(mat.id, cur);
  };

  for (const job of scheduledJobs) {
    const apt = aptMap.get(job.apartmentId);
    const unitLabel = apt?.normalizedUnitCode || apt?.unitCode || apt?.project || 'Lịch hẹn';
    const addedForJob = new Set<string>();

    // 1. Vật tư đã khai báo trên việc
    if (job.items && job.items.length > 0) {
      for (const it of job.items) {
        if (!it.materialId) continue;
        const mat = matMap.get(it.materialId);
        if (mat) {
          addNeed(mat, Math.max(1, it.quantity || 1), `${unitLabel} (vật tư việc)`);
          addedForJob.add(mat.id);
        }
      }
    } else if (job.packageId) {
      // 2. Bung thành phần từ gói đã chọn
      const pkg = pkgMap.get(job.packageId);
      if (pkg) {
        if (pkg.components && pkg.components.length > 0) {
          for (const c of pkg.components) {
            const mat = matMap.get(c.materialId);
            if (mat) {
              addNeed(mat, Math.max(1, c.quantity || 1), `${unitLabel} (${pkg.name})`);
              addedForJob.add(mat.id);
            }
          }
        } else if (pkg.defaultMaterialIds && pkg.defaultMaterialIds.length > 0) {
          for (const mid of pkg.defaultMaterialIds) {
            const mat = matMap.get(mid);
            if (mat) {
              addNeed(mat, 1, `${unitLabel} (${pkg.name})`);
              addedForJob.add(mat.id);
            }
          }
        }
      }
    }

    // 3. Vật tư gợi ý sửa chữa (Chặng 6B)
    if (job.suggestedMaterialIds && job.suggestedMaterialIds.length > 0) {
      for (const mid of job.suggestedMaterialIds) {
        if (addedForJob.has(mid)) continue;
        const mat = matMap.get(mid);
        if (mat) {
          addNeed(mat, 1, `${unitLabel} (gợi ý sửa chữa)`);
          addedForJob.add(mat.id);
        }
      }
    }

    // 4. Nếu là việc thay lõi chưa chọn gói/vật tư -> tự suy theo lõi đang đến hạn của máy qua dueEngine
    if (addedForJob.size === 0 && job.serviceTypes.includes('thay_loi') && job.machineId) {
      const machine = machineMap.get(job.machineId);
      if (machine) {
        const machineJobs = params.jobs.filter((x) => !x.deleted && x.machineId === machine.id);
        const groups: Array<'loi_tho' | 'cum_chuc_nang' | 'loi_ro'> = [
          'loi_tho',
          'cum_chuc_nang',
          'loi_ro',
        ];
        let matchedAnyDue = false;
        for (const cg of groups) {
          const cycle = params.reminderCycles?.find(
            (rc) => !rc.deleted && rc.machineId === machine.id && rc.coreGroup === cg
          );
          const ev = evaluateMachineCoreDue({
            machine,
            coreGroup: cg,
            machineJobs,
            settings: params.settings,
            today: params.dateISO,
            cycle,
          });
          if (ev.bucket === 'qua_han' || ev.bucket === 'trong_7_ngay' || ev.bucket === 'trong_30_ngay') {
            const picked = pickMaterialForDueCoreGroup(cg, machine, params.materials, params.settings);
            if (picked) {
              addNeed(
                picked.material,
                picked.quantity,
                `${unitLabel} (đến hạn ${cg === 'loi_tho' ? 'lõi thô' : cg === 'loi_ro' ? 'màng RO' : 'chức năng'})`
              );
              addedForJob.add(picked.material.id);
              matchedAnyDue = true;
            }
          }
        }
        // Fallback tối thiểu vật tư mặc định 3 lõi thô nếu máy chưa có mốc mà khách hẹn thay lõi
        if (!matchedAnyDue) {
          const fallbackPick = pickMaterialForDueCoreGroup('loi_tho', machine, params.materials, params.settings);
          if (fallbackPick) {
            addNeed(fallbackPick.material, fallbackPick.quantity, `${unitLabel} (dự kiến lõi thô)`);
          }
        }
      }
    } else if (addedForJob.size === 0 && job.serviceTypes.includes('thay_loi')) {
      // Việc hẹn thay lõi chưa gắn máy -> suy theo nhóm lõi đã chọn (hoặc mặc định 3 lõi thô) từ 1 nguồn duy nhất
      const targetGroups =
        job.coreGroupsReplaced && job.coreGroupsReplaced.length > 0
          ? job.coreGroupsReplaced
          : (['loi_tho'] as const);
      for (const cg of targetGroups) {
        if (cg === 'loi_tho' || cg === 'loi_ro') {
          const picked = pickMaterialForDueCoreGroup(cg, undefined, params.materials, params.settings);
          if (picked) {
            addNeed(
              picked.material,
              picked.quantity,
              `${unitLabel} (mặc định ${cg === 'loi_tho' ? '3 lõi thô' : 'lõi RO'})`
            );
          }
        }
      }
    }
  }

  const items: PackingListItem[] = Array.from(agg.values())
    .map(({ material, neededQty, sources }) => {
      const onHandQty = onHandMap.get(material.id) ?? 0;
      const shortageQty = Math.max(0, neededQty - Math.max(0, onHandQty));
      return {
        materialId: material.id,
        materialName: material.name,
        unit: material.unit || 'cái',
        neededQty,
        onHandQty,
        shortageQty,
        sources: Array.from(sources),
      };
    })
    .sort((a, b) => {
      if (b.shortageQty !== a.shortageQty) return b.shortageQty - a.shortageQty;
      return a.materialName.localeCompare(b.materialName, 'vi');
    });

  const shortageItems = items.filter((i) => i.shortageQty > 0);

  return {
    dateISO: params.dateISO,
    scheduledJobCount: scheduledJobs.length,
    items,
    shortageItems,
    hasShortage: shortageItems.length > 0,
  };
}

/** Định dạng tin nhắn "Chép DS đi mua" cho các vật tư đang thiếu trong ngày */
export function formatPackingShortageBuyList(result: DailyPackingListResult): string {
  if (result.shortageItems.length === 0) return '';
  const header = `DANH SÁCH CẦN MUA NGÀY ${formatDateVN(result.dateISO)}:`;
  const lines = result.shortageItems.map(
    (it, idx) =>
      `${idx + 1}. ${it.materialName}: thiếu ${it.shortageQty} ${it.unit} (cần ${it.neededQty}, kho còn ${it.onHandQty})`
  );
  return [header, ...lines].join('\n');
}
