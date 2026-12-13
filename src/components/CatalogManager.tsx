import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, Check, Minus, Package, Pencil, Plus, Search, Trash2, Wrench, X } from 'lucide-react';
import { db } from '../db/database';
import { newUUID } from '../utils/uuid';
import type { Material, MaterialGroup, PackageComponent, ServicePackage } from '../types/models';
import { formatMoney, MATERIAL_GROUP_LABELS } from '../utils/format';
import {
  addOrMergePackageComponent,
  getDefaultUnitForGroup,
  getPackageComponents,
  mergePackageComponents,
} from '../utils/inventoryEngine';

interface CatalogManagerProps {
  initialSection: 'materials' | 'packages';
  onBack: () => void;
}

const GROUPS: MaterialGroup[] = ['loi_tho', 'loi_ro', 'cum_chuc_nang', 'phu_kien', 'may'];

export function CatalogManager({ initialSection, onBack }: CatalogManagerProps) {
  const [section, setSection] = useState<'materials' | 'packages'>(initialSection);
  const [search, setSearch] = useState('');
  const [selectedGroup, setSelectedGroup] = useState<MaterialGroup | 'all'>('all');

  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];

  // Material editor modal state
  const [editingMat, setEditingMat] = useState<Material | null>(null);
  const [matName, setMatName] = useState('');
  const [matGroup, setMatGroup] = useState<MaterialGroup>('loi_tho');
  const [matUnit, setMatUnit] = useState('');
  const [matMinStock, setMatMinStock] = useState('');
  const [matImport, setMatImport] = useState('');
  const [matRef, setMatRef] = useState('');
  const [matNote, setMatNote] = useState('');

  // Package editor modal state
  const [editingPkg, setEditingPkg] = useState<ServicePackage | null>(null);
  const [pkgName, setPkgName] = useState('');
  const [pkgPrice, setPkgPrice] = useState('');
  const [pkgRole, setPkgRole] = useState<'chu_nha' | 'khach_thue' | 'tat_ca'>('tat_ca');
  const [pkgFullSet, setPkgFullSet] = useState(false);
  const [pkgDesc, setPkgDesc] = useState('');
  const [pkgComponents, setPkgComponents] = useState<PackageComponent[]>([]);
  const [addCompMatId, setAddCompMatId] = useState('');
  const [addCompQty, setAddCompQty] = useState('1');

  const matById = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  const filteredMaterials = useMemo(() => {
    const q = search.trim().toLowerCase();
    return materials.filter((m) => {
      if (selectedGroup !== 'all' && m.group !== selectedGroup) return false;
      if (q && !m.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [materials, search, selectedGroup]);

  function openNewMaterial() {
    const grp = selectedGroup === 'all' ? 'loi_tho' : selectedGroup;
    setEditingMat({
      id: newUUID(),
      name: '',
      group: grp,
      importPrice: 0,
      refPrice: 0,
      active: true,
    });
    setMatName('');
    setMatGroup(grp);
    setMatUnit(getDefaultUnitForGroup(grp));
    setMatMinStock('');
    setMatImport('');
    setMatRef('');
    setMatNote('');
  }

  function openEditMaterial(m: Material) {
    setEditingMat(m);
    setMatName(m.name);
    setMatGroup(m.group);
    setMatUnit(m.unit ?? getDefaultUnitForGroup(m.group));
    setMatMinStock(typeof m.minStock === 'number' ? String(m.minStock) : '');
    setMatImport(m.importPrice ? String(m.importPrice) : '');
    setMatRef(m.refPrice ? String(m.refPrice) : '');
    setMatNote(m.notes ?? '');
  }

  async function saveMaterial() {
    if (!editingMat || !matName.trim()) return;
    const importNum = Number(matImport.replace(/[^\d]/g, '')) || 0;
    const refNum = Number(matRef.replace(/[^\d]/g, '')) || 0;
    const minStockNum = matMinStock.trim()
      ? Math.max(0, Number(matMinStock.replace(/[^\d]/g, '')) || 0)
      : undefined;
    await db.materials.put({
      ...editingMat,
      name: matName.trim(),
      group: matGroup,
      unit: matUnit.trim() || getDefaultUnitForGroup(matGroup),
      minStock: minStockNum,
      importPrice: importNum,
      refPrice: refNum,
      missingImportPrice: importNum <= 0,
      notes: matNote.trim() || undefined,
      active: true,
    });
    setEditingMat(null);
  }

  function openNewPackage() {
    setEditingPkg({
      id: newUUID(),
      name: '',
      price: 300000,
      targetRole: 'tat_ca',
      isFullSet: false,
      defaultMaterialIds: [],
      components: [],
      active: true,
    });
    setPkgName('');
    setPkgPrice('');
    setPkgRole('tat_ca');
    setPkgFullSet(false);
    setPkgDesc('');
    setPkgComponents([]);
    setAddCompMatId('');
    setAddCompQty('1');
  }

  function openEditPackage(p: ServicePackage) {
    setEditingPkg(p);
    setPkgName(p.name);
    setPkgPrice(String(p.price));
    setPkgRole(p.targetRole);
    setPkgFullSet(p.isFullSet);
    setPkgDesc(p.description ?? '');
    setPkgComponents(getPackageComponents(p));
    setAddCompMatId('');
    setAddCompQty('1');
  }

  function addComponentToPkg() {
    if (!addCompMatId) return;
    const qty = Math.max(1, Math.round(Number(addCompQty) || 1));
    setPkgComponents((prev) => addOrMergePackageComponent(prev, addCompMatId, qty));
    setAddCompMatId('');
    setAddCompQty('1');
  }

  function updatePkgCompQty(idx: number, delta: number) {
    setPkgComponents((prev) => {
      const next = [...prev];
      const q = next[idx].quantity + delta;
      if (q <= 0) next.splice(idx, 1);
      else next[idx] = { ...next[idx], quantity: q };
      return next;
    });
  }

  function setPkgCompQtyExact(idx: number, raw: string) {
    const num = Math.max(1, Math.round(Number(raw.replace(/[^\d]/g, '')) || 1));
    setPkgComponents((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], quantity: num };
      return next;
    });
  }

  async function savePackage() {
    if (!editingPkg || !pkgName.trim()) return;
    const priceNum = Number(pkgPrice.replace(/[^\d]/g, '')) || 0;
    // Nếu người dùng đã chọn 1 vật tư ở ô thêm nhưng bấm Lưu luôn -> tự gộp vào gói để không mất
    const withPending = addCompMatId
      ? addOrMergePackageComponent(
          pkgComponents,
          addCompMatId,
          Math.max(1, Math.round(Number(addCompQty) || 1))
        )
      : pkgComponents;
    const cleanComps = mergePackageComponents(withPending);
    await db.packages.put({
      ...editingPkg,
      name: pkgName.trim(),
      price: priceNum,
      targetRole: pkgRole,
      isFullSet: pkgFullSet,
      components: cleanComps,
      defaultMaterialIds: cleanComps.map((c) => c.materialId),
      description: pkgDesc.trim() || undefined,
      active: true,
    });
    setEditingPkg(null);
  }

  return (
    <div className="space-y-4 pb-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 active:bg-slate-100"
          aria-label="Quay lại"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <h2 className="text-lg font-bold text-slate-900">Bảng giá & Gói dịch vụ</h2>
          <p className="text-xs text-slate-500">Chạm vào từng mục để sửa giá nhập / giá bán</p>
        </div>
      </div>

      {/* Segment Switch */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-200/70 p-1">
        <button
          type="button"
          onClick={() => setSection('materials')}
          className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-all ${
            section === 'materials' ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-600'
          }`}
        >
          <Wrench className="h-4 w-4" />
          Vật tư ({materials.length})
        </button>
        <button
          type="button"
          onClick={() => setSection('packages')}
          className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-all ${
            section === 'packages' ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-600'
          }`}
        >
          <Package className="h-4 w-4" />
          Gói mẫu ({packages.length})
        </button>
      </div>

      {section === 'materials' ? (
        <div className="space-y-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm tên lõi, phụ kiện..."
                className="h-12 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3 text-base focus:border-sky-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={openNewMaterial}
              className="flex h-12 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-bold text-white shadow-sm active:bg-sky-700"
            >
              <Plus className="h-5 w-5" />
              Thêm
            </button>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedGroup('all')}
              className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-semibold ${
                selectedGroup === 'all'
                  ? 'bg-sky-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
            >
              Tất cả ({materials.length})
            </button>
            {GROUPS.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setSelectedGroup(g)}
                className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-semibold ${
                  selectedGroup === g
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                {MATERIAL_GROUP_LABELS[g]}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {filteredMaterials.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => openEditMaterial(m)}
                className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs active:bg-slate-50"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold text-slate-900">{m.name}</span>
                    {m.missingImportPrice && (
                      <span className="shrink-0 rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">
                        Thiếu giá nhập
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                    <span>{MATERIAL_GROUP_LABELS[m.group]}</span>
                    <span>•</span>
                    <span>
                      Nhập: <strong className="text-slate-800">{formatMoney(m.importPrice)}</strong>
                    </span>
                    <span>
                      Tham khảo: <strong className="text-sky-700">{formatMoney(m.refPrice)}</strong>
                    </span>
                  </div>
                </div>
                <Pencil className="h-4 w-4 shrink-0 text-slate-400" />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <button
            type="button"
            onClick={openNewPackage}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white shadow-sm active:bg-sky-700"
          >
            <Plus className="h-5 w-5" />
            Thêm gói dịch vụ mới
          </button>

          <div className="space-y-2.5">
            {packages.map((p) => {
              const comps = getPackageComponents(p);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => openEditPackage(p)}
                  className="w-full rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs active:bg-slate-50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-slate-900">{p.name}</div>
                      {p.description && (
                        <p className="mt-0.5 text-xs text-slate-500">{p.description}</p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-base font-extrabold text-sky-700">
                        {formatMoney(p.price)}
                      </div>
                    </div>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {p.isFullSet && (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                        Thay toàn bộ
                      </span>
                    )}
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      {p.targetRole === 'chu_nha'
                        ? 'Ưu tiên Chủ nhà'
                        : p.targetRole === 'khach_thue'
                          ? 'Ưu tiên Khách thuê'
                          : 'Dùng chung'}
                    </span>
                    <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-bold text-sky-800">
                      {comps.length} vật tư trừ kho
                    </span>
                  </div>
                  {comps.length > 0 && (
                    <div className="mt-2 rounded-xl bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                      Thành phần:{' '}
                      {comps
                        .map((c) => `${matById.get(c.materialId)?.name || c.materialId} x${c.quantity}`)
                        .join(', ')}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Modal sửa/thêm vật tư */}
      {editingMat && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                {materials.some((m) => m.id === editingMat.id) ? 'Sửa vật tư' : 'Thêm vật tư mới'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingMat(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Tên vật tư</label>
                <input
                  type="text"
                  value={matName}
                  onChange={(e) => setMatName(e.target.value)}
                  placeholder="Ví dụ: Kangaroo thường 1-2-3"
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Nhóm</label>
                <select
                  value={matGroup}
                  onChange={(e) => setMatGroup(e.target.value as MaterialGroup)}
                  className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3 focus:border-sky-500 focus:outline-none"
                >
                  {GROUPS.map((g) => (
                    <option key={g} value={g}>
                      {MATERIAL_GROUP_LABELS[g]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Giá nhập (đ)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={matImport}
                    onChange={(e) => setMatImport(e.target.value)}
                    placeholder="90000"
                    className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Giá tham khảo (đ)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={matRef}
                    onChange={(e) => setMatRef(e.target.value)}
                    placeholder="150000"
                    className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Đơn vị tính</label>
                  <input
                    type="text"
                    value={matUnit}
                    onChange={(e) => setMatUnit(e.target.value)}
                    placeholder="bộ / cái"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Tồn tối thiểu (nhắc)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={matMinStock}
                    onChange={(e) => setMatMinStock(e.target.value)}
                    placeholder="Mặc định Cài đặt"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Ghi chú (nếu có)</label>
                <input
                  type="text"
                  value={matNote}
                  onChange={(e) => setMatNote(e.target.value)}
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={saveMaterial}
                className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white active:bg-sky-700"
              >
                <Check className="h-5 w-5" />
                Lưu vật tư
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal sửa/thêm gói mẫu */}
      {editingPkg && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                {packages.some((p) => p.id === editingPkg.id) ? 'Sửa gói dịch vụ' : 'Thêm gói mới'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingPkg(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Tên gói</label>
                <input
                  type="text"
                  value={pkgName}
                  onChange={(e) => setPkgName(e.target.value)}
                  placeholder="Ví dụ: Thay 3 lõi thô máy thường"
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Giá trọn gói (đ)</label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={pkgPrice}
                  onChange={(e) => setPkgPrice(e.target.value)}
                  placeholder="300000"
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Ưu tiên gợi ý cho</label>
                <select
                  value={pkgRole}
                  onChange={(e) => setPkgRole(e.target.value as 'chu_nha' | 'khach_thue' | 'tat_ca')}
                  className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3 focus:border-sky-500 focus:outline-none"
                >
                  <option value="chu_nha">Chủ nhà</option>
                  <option value="khach_thue">Khách thuê</option>
                  <option value="tat_ca">Tất cả</option>
                </select>
              </div>
              <label className="flex min-h-[44px] items-center gap-3 rounded-xl border border-slate-200 px-3.5 py-2">
                <input
                  type="checkbox"
                  checked={pkgFullSet}
                  onChange={(e) => setPkgFullSet(e.target.checked)}
                  className="h-5 w-5 accent-sky-600"
                />
                <span className="text-sm font-medium text-slate-800">
                  Đây là gói thay toàn bộ lõi (dùng để thống kê tỷ lệ thay toàn bộ)
                </span>
              </label>
              {/* Thành phần vật tư của gói (hỗ trợ nhiều dòng vật tư + SL, tự gộp trùng, tự trừ kho khi Đã xong) */}
              <div className="space-y-2.5 rounded-2xl border border-sky-200 bg-sky-50/60 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-sky-950">
                    Thành phần vật tư của gói ({pkgComponents.length} món)
                  </div>
                  {pkgComponents.length > 0 && (
                    <span className="text-[11px] font-bold text-slate-500">
                      Vốn nội bộ:{' '}
                      {formatMoney(
                        pkgComponents.reduce(
                          (s, c) => s + (matById.get(c.materialId)?.importPrice ?? 0) * c.quantity,
                          0
                        )
                      )}
                    </span>
                  )}
                </div>

                {pkgComponents.length === 0 ? (
                  <p className="text-[11px] text-slate-500">
                    Chưa có vật tư nào. Chọn vật tư bên dưới rồi bấm &ldquo;+ Thêm vật tư&rdquo; (có thể thêm nhiều món).
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {pkgComponents.map((comp, idx) => (
                      <div
                        key={comp.materialId}
                        className="flex items-center justify-between gap-2 rounded-xl border border-sky-100 bg-white px-2.5 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-bold text-slate-800">
                            {matById.get(comp.materialId)?.name || comp.materialId}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {MATERIAL_GROUP_LABELS[matById.get(comp.materialId)?.group ?? 'phu_kien']}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => updatePkgCompQty(idx, -1)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700"
                            aria-label="Giảm số lượng"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            value={comp.quantity}
                            onChange={(e) => setPkgCompQtyExact(idx, e.target.value)}
                            className="h-8 w-11 rounded-lg border border-slate-200 bg-white text-center text-xs font-extrabold text-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => updatePkgCompQty(idx, 1)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700"
                            aria-label="Tăng số lượng"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPkgComponents((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="ml-0.5 flex h-8 w-8 items-center justify-center rounded-lg text-rose-600"
                            aria-label="Xóa vật tư khỏi gói"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5 border-t border-sky-200/70 pt-2">
                  <select
                    value={addCompMatId}
                    onChange={(e) => setAddCompMatId(e.target.value)}
                    className="h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="">-- Chọn vật tư thêm vào gói --</option>
                    {materials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({MATERIAL_GROUP_LABELS[m.group]})
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5">
                      <span className="text-[11px] font-bold text-slate-500">SL:</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={addCompQty}
                        onChange={(e) => setAddCompQty(e.target.value)}
                        className="w-12 text-center text-xs font-extrabold text-slate-900 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!addCompMatId}
                      onClick={addComponentToPkg}
                      className="flex h-10 flex-1 items-center justify-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700 disabled:opacity-40"
                    >
                      <Plus className="h-4 w-4" />
                      + Thêm vật tư
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Mô tả ngắn</label>
                <input
                  type="text"
                  value={pkgDesc}
                  onChange={(e) => setPkgDesc(e.target.value)}
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={savePackage}
                className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white active:bg-sky-700"
              >
                <Check className="h-5 w-5" />
                Lưu gói dịch vụ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
