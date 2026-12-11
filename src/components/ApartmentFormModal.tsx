import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { db } from '../db/database';
import type { Apartment, Contact, ContactRole, Machine } from '../types/models';
import { normalizeUnitCode } from '../utils/excelImporter';
import { ROLE_LABELS, todayISO } from '../utils/format';
import { slugText } from '../utils/reviewEngine';
import { normalizePhoneVN } from '../utils/zalo';

const POPULAR_PROJECTS = [
  'Rivana',
  'E home 4',
  'Bcons Garden',
  'Marina Tower',
  'Sunview Town',
  'Phú Hoàng Anh',
  'Opal Skyline',
  'Charm',
  'Nhà riêng',
];

interface ApartmentFormModalProps {
  /** Truyền vào nếu đang SỬA căn có sẵn; bỏ trống để THÊM căn mới */
  apartment?: Apartment;
  onClose: () => void;
  onSaved: (apartmentId: string) => void;
  onNotify: (msg: string) => void;
}

export function ApartmentFormModal({
  apartment,
  onClose,
  onSaved,
  onNotify,
}: ApartmentFormModalProps) {
  const isEdit = Boolean(apartment);
  const existingApartments = useLiveQuery(() => db.apartments.toArray(), []) ?? [];

  const [project, setProject] = useState(apartment?.project || 'Rivana');
  const [unitCode, setUnitCode] = useState(apartment?.unitCode || '');
  const [detailAddress, setDetailAddress] = useState(apartment?.detailAddress || '');
  const [mapsLink, setMapsLink] = useState(apartment?.mapsLink || '');
  const [notes, setNotes] = useState(apartment?.notes || '');

  // Chỉ dùng khi THÊM căn mới
  const [contactRole, setContactRole] = useState<ContactRole>('chu_nha');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactZalo, setContactZalo] = useState('');
  const [machineBrand, setMachineBrand] = useState('');
  const [machineModel, setMachineModel] = useState('');
  const [saving, setSaving] = useState(false);

  const normalizedPreview = useMemo(
    () => (unitCode.trim() ? normalizeUnitCode(unitCode.trim()) : ''),
    [unitCode]
  );

  const duplicateWarningApt = useMemo(() => {
    if (!normalizedPreview) return undefined;
    const pSlug = slugText(project);
    return existingApartments.find(
      (a) =>
        a.id !== apartment?.id &&
        a.normalizedUnitCode === normalizedPreview &&
        slugText(a.project) === pSlug
    );
  }, [existingApartments, apartment?.id, normalizedPreview, project]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;

    const cleanProject = project.trim() || 'Nhà riêng';
    const cleanUnit = unitCode.trim();
    const cleanAddr = detailAddress.trim() || cleanUnit;
    if (!cleanUnit && !cleanAddr && !contactName.trim()) {
      onNotify('Hãy nhập ít nhất Mã căn hoặc Địa chỉ chi tiết.');
      return;
    }

    setSaving(true);
    try {
      const nowISO = new Date().toISOString();
      const normCode = normalizeUnitCode(cleanUnit || cleanAddr);

      if (isEdit && apartment) {
        await db.apartments.update(apartment.id, {
          project: cleanProject,
          unitCode: cleanUnit,
          normalizedUnitCode: normCode,
          detailAddress: cleanAddr,
          mapsLink: mapsLink.trim() || undefined,
          notes: notes.trim() || undefined,
          updatedAt: nowISO,
        });
        onNotify('Đã cập nhật thông tin căn hộ!');
        onSaved(apartment.id);
        return;
      }

      // Tạo căn hộ mới (+ khách + máy nếu có nhập)
      const aptId = `apt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const cleanPhone = normalizePhoneVN(contactPhone) || undefined;
      const hasContactInput = Boolean(contactName.trim() || cleanPhone || contactZalo.trim());

      let newContact: Contact | undefined;
      if (hasContactInput) {
        newContact = {
          id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: contactName.trim() || contactZalo.trim() || 'Khách hàng',
          phone: cleanPhone,
          zaloName: contactZalo.trim() || undefined,
          source: 'khac',
          role: contactRole,
          createdAt: nowISO,
          updatedAt: nowISO,
        };
      }

      const newApt: Apartment = {
        id: aptId,
        project: cleanProject,
        unitCode: cleanUnit,
        normalizedUnitCode: normCode,
        detailAddress: cleanAddr,
        mapsLink: mapsLink.trim() || undefined,
        ownerContactId: newContact && contactRole === 'chu_nha' ? newContact.id : undefined,
        currentTenantContactId:
          newContact && contactRole === 'khach_thue' ? newContact.id : undefined,
        occupancyHistory: newContact
          ? [
              {
                contactId: newContact.id,
                role: contactRole,
                fromDate: todayISO(),
                isCurrent: true,
              },
            ]
          : [],
        notes: notes.trim() || undefined,
        createdAt: nowISO,
        updatedAt: nowISO,
      };

      const newMachine: Machine = {
        id: `mac_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        apartmentId: aptId,
        brand: machineBrand.trim() || 'Chưa rõ hãng',
        model: machineModel.trim(),
        createdAt: nowISO,
        updatedAt: nowISO,
      };

      await db.transaction('rw', [db.apartments, db.contacts, db.machines], async () => {
        if (newContact) await db.contacts.put(newContact);
        await db.apartments.put(newApt);
        await db.machines.put(newMachine);
      });

      onNotify('Đã thêm căn hộ mới!');
      onSaved(aptId);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
      <form
        onSubmit={handleSubmit}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-extrabold text-slate-900">
            {isEdit ? 'Sửa thông tin căn hộ' : 'Thêm căn hộ mới'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Dự án / Tòa */}
        <div className="space-y-1.5">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Dự án / Tòa nhà
          </label>
          <div className="flex flex-wrap gap-1.5">
            {POPULAR_PROJECTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProject(p)}
                className={`rounded-full px-3 py-1 text-xs font-bold ${
                  project === p
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder="Tên dự án hoặc Nhà riêng"
            className="h-11 w-full rounded-xl border border-slate-300 px-3.5 text-sm font-semibold"
          />
        </div>

        {/* Mã căn */}
        <div className="space-y-1.5">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Mã căn hộ
          </label>
          <input
            type="text"
            value={unitCode}
            onChange={(e) => setUnitCode(e.target.value)}
            placeholder="Ví dụ: A2.23.08 hoặc B0503"
            className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-base font-bold"
          />
          {normalizedPreview && (
            <div className="text-xs text-slate-500">
              Mã chuẩn hóa: <strong className="text-sky-700">{normalizedPreview}</strong>
            </div>
          )}
          {duplicateWarningApt && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                Đã có căn <strong>{duplicateWarningApt.normalizedUnitCode}</strong> ({duplicateWarningApt.project}). Nếu lưu thêm, hệ thống sẽ đưa vào mục <strong>Cần kiểm tra → Nghi trùng mã căn</strong>.
              </span>
            </div>
          )}
        </div>

        {/* Địa chỉ chi tiết */}
        <div className="space-y-1">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Địa chỉ chi tiết (nếu là nhà phố hoặc cần ghi rõ thêm)
          </label>
          <input
            type="text"
            value={detailAddress}
            onChange={(e) => setDetailAddress(e.target.value)}
            placeholder="Số nhà, đường, phường..."
            className="h-11 w-full rounded-xl border border-slate-300 px-3.5 text-sm"
          />
        </div>

        {/* Link Google Maps */}
        <div className="space-y-1">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Link Google Maps (tùy chọn)
          </label>
          <input
            type="url"
            value={mapsLink}
            onChange={(e) => setMapsLink(e.target.value)}
            placeholder="https://maps.app.goo.gl/..."
            className="h-11 w-full rounded-xl border border-slate-300 px-3.5 text-sm"
          />
        </div>

        {/* Ghi chú căn */}
        <div className="space-y-1">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Ghi chú căn hộ
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Ví dụ: Gửi xe hầm B2, thang máy số 3..."
            className="w-full rounded-xl border border-slate-300 p-3 text-sm"
          />
        </div>

        {/* Phần thêm nhanh Khách & Máy khi tạo căn mới */}
        {!isEdit && (
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
              Người liên hệ ban đầu (tùy chọn)
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['chu_nha', 'khach_thue', 'chua_ro'] as ContactRole[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setContactRole(r)}
                  className={`h-10 rounded-xl text-xs font-bold ${
                    contactRole === r
                      ? 'bg-sky-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {ROLE_LABELS[r]}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Tên khách hàng (vd: Chị Trúc)"
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="tel"
                inputMode="tel"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="SĐT (nếu có)"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
              />
              <input
                type="text"
                value={contactZalo}
                onChange={(e) => setContactZalo(e.target.value)}
                placeholder="Tên gợi nhớ Zalo"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
              />
            </div>

            <div className="border-t border-slate-200 pt-2.5 text-xs font-extrabold uppercase tracking-wide text-slate-600">
              Máy lọc nước ban đầu (tùy chọn)
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={machineBrand}
                onChange={(e) => setMachineBrand(e.target.value)}
                placeholder="Hãng (Karofi, Kangaroo...)"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
              />
              <input
                type="text"
                value={machineModel}
                onChange={(e) => setMachineModel(e.target.value)}
                placeholder="Model (nếu biết)"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
              />
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={saving}
          className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white shadow-sm active:bg-sky-700 disabled:opacity-60"
        >
          <CheckCircle2 className="h-5 w-5" />
          {saving ? 'Đang lưu...' : isEdit ? 'Lưu thay đổi' : 'Tạo căn hộ'}
        </button>
      </form>
    </div>
  );
}
