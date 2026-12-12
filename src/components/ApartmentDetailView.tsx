import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Droplets,
  HelpCircle,
  History,
  Home,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  ShoppingBag,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  Contact,
  ContactRole,
  CoreGroup,
  DatePrecision,
  Job,
  Machine,
  Referrer,
} from '../types/models';
import {
  buildApproxDate,
  deleteApartmentCascade,
  evaluateApartmentCores,
  formatApproxDateVN,
  resolveApartmentContactBundle,
  transitionApartmentTenant,
  updateMachineMilestone,
} from '../utils/apartmentActions';
import {
  ALL_CORE_GROUPS,
  formatOverdueLabel,
  type BaseDateSource,
  type CoreDueEvaluation,
  type DueBucket,
} from '../utils/dueEngine';
import {
  evaluateMachineTdsHealth,
  TDS_FIELD_LABELS,
  TDS_FIELD_ORDER,
  TDS_LEGACY_UNCERTAIN_NOTE,
} from '../utils/tdsEngine';
import {
  CUSTOMER_TAG_COLORS,
  CUSTOMER_TAG_LABELS,
  evaluateApartmentTags,
  PRIVATE_CUSTOMER_TAGS,
  PUBLIC_CUSTOMER_TAGS,
  toggleManualApartmentTag,
} from '../utils/customerTagEngine';
import {
  CORE_GROUP_LABELS,
  formatDateVN,
  formatMoney,
  ROLE_LABELS,
  SERVICE_LABELS,
  STATUS_LABELS,
  todayISO,
} from '../utils/format';
import {
  buildGoogleMapsUrl,
  copyToClipboard,
  renderTemplateString,
} from '../utils/messaging';
import { buildZaloAutoKeyword, normalizePhoneVN } from '../utils/zalo';
import { newUUID } from '../utils/uuid';
import { ApartmentFormModal } from './ApartmentFormModal';
import { MachineFormModal } from './MachineFormModal';
import { MessageSheet } from './MessageSheet';
import { PhotoGallery } from './PhotoGallery';
import {
  formatMachineDisplayName,
  isMachineMissingBrandOrType,
} from '../data/machinePresets';
import type { QuickJobPrefill } from './TodayView';

interface ApartmentDetailViewProps {
  apartmentId: string;
  onBack: () => void;
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenSellMachine?: (apartmentId: string) => void;
  onNotify: (msg: string) => void;
}

const MISSING_MILESTONE_QUESTION =
  'Anh/chị mua máy khoảng khi nào, lần gần nhất thay lõi là khi nào ạ?';

const CORE_BUCKET_BADGE: Record<DueBucket, string> = {
  qua_han: 'bg-rose-100 text-rose-800 border-rose-200',
  trong_7_ngay: 'bg-amber-100 text-amber-900 border-amber-200',
  trong_30_ngay: 'bg-sky-100 text-sky-800 border-sky-200',
  chua_den_han: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  thieu_moc: 'bg-slate-100 text-slate-600 border-slate-200',
};

const SOURCE_LABEL: Record<BaseDateSource, string> = {
  job: 'Qua mình',
  external: 'Người khác (ước tính)',
  purchase: 'Ngày mua (ước tính)',
  none: 'Chưa có mốc',
};

const JOB_STATUS_COLOR: Record<Job['status'], string> = {
  da_xong: 'bg-emerald-100 text-emerald-800',
  hen: 'bg-sky-100 text-sky-800',
  da_bao_gia: 'bg-violet-100 text-violet-800',
  doi_phan_hoi: 'bg-amber-100 text-amber-800',
  moi_lien_he: 'bg-slate-100 text-slate-700',
  khong_phan_hoi: 'bg-slate-200 text-slate-600',
  huy: 'bg-rose-100 text-rose-700',
};

interface ContactEditorState {
  slot: 'owner' | 'tenant';
  contactId?: string;
  name: string;
  phone: string;
  zaloName: string;
  notes: string;
}

interface MilestoneEditorState {
  machineId: string;
  target: CoreGroup | 'purchase';
  precision: DatePrecision;
  exactDate: string;
  month: string;
  year: string;
}

export function ApartmentDetailView({
  apartmentId,
  onBack,
  onOpenQuickJob,
  onOpenSellMachine,
  onNotify,
}: ApartmentDetailViewProps) {
  const apartment = useLiveQuery(() => db.apartments.get(apartmentId).then((a) => (a && !a.deleted ? a : undefined)), [apartmentId]);
  const allApartments = useLiveQuery(() => db.apartments.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const aptMachines =
    useLiveQuery(() => db.machines.where('apartmentId').equals(apartmentId).toArray().then((l) => l.filter((x) => !x.deleted)), [apartmentId]) ??
    [];
  const aptJobs =
    useLiveQuery(() => db.jobs.where('apartmentId').equals(apartmentId).toArray().then((l) => l.filter((x) => !x.deleted)), [apartmentId]) ??
    [];
  const contacts = useLiveQuery(() => db.contacts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const referrers = useLiveQuery(() => db.referrers.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const reminderCycles =
    useLiveQuery(
      () => db.reminderCycles.where('apartmentId').equals(apartmentId).toArray().then((l) => l.filter((x) => !x.deleted)),
      [apartmentId]
    ) ?? [];
  const templates = useLiveQuery(() => db.templates.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const packages = useLiveQuery(() => db.packages.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const materials = useLiveQuery(() => db.materials.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const [showEditApt, setShowEditApt] = useState(false);
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0);
  const [deleting, setDeleting] = useState(false);

  const [contactEditor, setContactEditor] = useState<ContactEditorState | null>(null);
  const [showTenantMoveModal, setShowTenantMoveModal] = useState(false);
  const [tenantMoveMode, setTenantMoveMode] = useState<'new_tenant' | 'moved_out_only'>('new_tenant');
  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantPhone, setNewTenantPhone] = useState('');
  const [newTenantZalo, setNewTenantZalo] = useState('');
  const [newTenantNote, setNewTenantNote] = useState('');
  const [tenantMoveDate, setTenantMoveDate] = useState(todayISO());
  const [postMoveReminder, setPostMoveReminder] = useState<{
    newTenant?: Contact;
    ownerContact?: Contact;
  } | null>(null);

  const [showPastTenants, setShowPastTenants] = useState(false);

  const [machineModal, setMachineModal] = useState<{ open: boolean; machine?: Machine } | null>(
    null
  );
  const [milestoneEditor, setMilestoneEditor] = useState<MilestoneEditorState | null>(null);

  const [editingReferrer, setEditingReferrer] = useState(false);
  const [newRefName, setNewRefName] = useState('');
  const [newRefPhone, setNewRefPhone] = useState('');
  const [showAddRefForm, setShowAddRefForm] = useState(false);

  const [quickPhoneEdit, setQuickPhoneEdit] = useState<{ contactId: string; value: string } | null>(
    null
  );

  const [messageTarget, setMessageTarget] = useState<{
    contact?: Contact;
    subtitle?: string;
    initialMessage?: string;
  } | null>(null);

  const today = todayISO();
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7));

  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const referrerById = useMemo(() => new Map(referrers.map((r) => [r.id, r])), [referrers]);
  const cycleById = useMemo(
    () => new Map(reminderCycles.map((rc) => [rc.id, rc])),
    [reminderCycles]
  );

  const jobsByMachine = useMemo(() => {
    const map = new Map<string, Job[]>();
    for (const j of aptJobs) {
      if (!j.machineId) continue;
      const arr = map.get(j.machineId) ?? [];
      arr.push(j);
      map.set(j.machineId, arr);
    }
    return map;
  }, [aptJobs]);

  const [showPrivateTags, setShowPrivateTags] = useState(false);

  const sortedJobs = useMemo(() => {
    return [...aptJobs].sort((a, b) => {
      const da = a.executionDate || a.scheduledDate || a.contactDate || a.createdAt || '';
      const dbDate = b.executionDate || b.scheduledDate || b.contactDate || b.createdAt || '';
      return dbDate.localeCompare(da);
    });
  }, [aptJobs]);

  const contactBundle = useMemo(() => {
    if (!apartment) return null;
    return resolveApartmentContactBundle(apartment, contactById, aptJobs);
  }, [apartment, contactById, aptJobs]);

  const coreSummary = useMemo(() => {
    return evaluateApartmentCores({
      machines: aptMachines,
      jobsByMachine,
      cycleById,
      settings,
      today,
    });
  }, [aptMachines, jobsByMachine, cycleById, settings, today]);

  if (!apartment || !contactBundle) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-3">
        <p className="text-sm font-semibold text-slate-600">Không tìm thấy thông tin căn hộ.</p>
        <button
          type="button"
          onClick={onBack}
          className="h-11 rounded-xl bg-sky-600 px-5 text-sm font-bold text-white"
        >
          Quay lại danh sách căn
        </button>
      </div>
    );
  }

  const { ownerContact, tenantContact, primaryContact, effectiveRole } = contactBundle;
  const unitTitle =
    apartment.normalizedUnitCode ||
    apartment.unitCode ||
    apartment.detailAddress ||
    apartment.project;

  const isRoleUnknown = !apartment.ownerContactId && !apartment.currentTenantContactId;

  const pastTenants = (apartment.occupancyHistory ?? [])
    .filter((h) => !h.isCurrent)
    .slice()
    .reverse();

  const currentReferrerId =
    apartment.defaultReferrerId || primaryContact?.referrerId || ownerContact?.referrerId;
  const currentReferrer = currentReferrerId ? referrerById.get(currentReferrerId) : undefined;

  // --- Handlers ---

  async function handleQuickAssignRole(role: 'chu_nha' | 'khach_thue') {
    if (!apartment) return;
    const nowISO = new Date().toISOString();

    if (primaryContact) {
      const nextHistory = (apartment.occupancyHistory ?? []).map((h) =>
        h.contactId === primaryContact.id ? { ...h, role, isCurrent: true } : h
      );
      if (!nextHistory.some((h) => h.contactId === primaryContact.id)) {
        nextHistory.push({
          contactId: primaryContact.id,
          role,
          fromDate: todayISO(),
          isCurrent: true,
        });
      }

      await db.transaction('rw', [db.apartments, db.contacts], async () => {
        await db.contacts.update(primaryContact.id, { role, updatedAt: nowISO });
        await db.apartments.update(apartment.id, {
          ownerContactId: role === 'chu_nha' ? primaryContact.id : apartment.ownerContactId,
          currentTenantContactId:
            role === 'khach_thue' ? primaryContact.id : apartment.currentTenantContactId,
          occupancyHistory: nextHistory,
          updatedAt: nowISO,
        });
      });
      onNotify(`Đã cập nhật ${primaryContact.name} là ${ROLE_LABELS[role]}!`);
    } else {
      openContactEditor(role === 'chu_nha' ? 'owner' : 'tenant');
    }
  }

  function openContactEditor(slot: 'owner' | 'tenant', existing?: Contact) {
    setContactEditor({
      slot,
      contactId: existing?.id,
      name: existing?.name || '',
      phone: existing?.phone || '',
      zaloName: existing?.zaloName || '',
      notes: existing?.notes || '',
    });
  }

  async function handleSaveContactEditor(e: React.FormEvent) {
    e.preventDefault();
    if (!contactEditor || !apartment) return;
    const trimmedName = contactEditor.name.trim();
    if (!trimmedName) {
      onNotify('Hãy nhập tên người liên hệ.');
      return;
    }

    const nowISO = new Date().toISOString();
    const role: ContactRole = contactEditor.slot === 'owner' ? 'chu_nha' : 'khach_thue';
    const cleanPhone = normalizePhoneVN(contactEditor.phone) || undefined;
    const cleanZalo = contactEditor.zaloName.trim() || undefined;
    const cleanNotes = contactEditor.notes.trim() || undefined;

    if (contactEditor.contactId) {
      await db.contacts.update(contactEditor.contactId, {
        name: trimmedName,
        phone: cleanPhone,
        zaloName: cleanZalo,
        notes: cleanNotes,
        role,
        updatedAt: nowISO,
      });
      onNotify(`Đã lưu thông tin ${ROLE_LABELS[role]}!`);
    } else {
      const newCt: Contact = {
        id: newUUID(),
        name: trimmedName,
        phone: cleanPhone,
        zaloName: cleanZalo,
        source: 'khac',
        role,
        notes: cleanNotes,
        createdAt: nowISO,
        updatedAt: nowISO,
      };
      const nextHistory = [
        ...(apartment.occupancyHistory ?? []),
        {
          contactId: newCt.id,
          role,
          fromDate: todayISO(),
          isCurrent: true,
        },
      ];
      await db.transaction('rw', [db.contacts, db.apartments], async () => {
        await db.contacts.put(newCt);
        await db.apartments.update(apartment.id, {
          ownerContactId: slotToField(contactEditor.slot, newCt.id, apartment.ownerContactId, 'owner'),
          currentTenantContactId: slotToField(
            contactEditor.slot,
            newCt.id,
            apartment.currentTenantContactId,
            'tenant'
          ),
          occupancyHistory: nextHistory,
          updatedAt: nowISO,
        });
      });
      onNotify(`Đã thêm ${ROLE_LABELS[role]} "${trimmedName}"!`);
    }
    setContactEditor(null);
  }

  function slotToField(
    slot: 'owner' | 'tenant',
    newId: string,
    currentVal: string | undefined,
    target: 'owner' | 'tenant'
  ): string | undefined {
    return slot === target ? newId : currentVal;
  }

  async function handleConfirmTenantMove(e: React.FormEvent) {
    e.preventDefault();
    if (!apartment) return;
    if (tenantMoveMode === 'new_tenant' && !newTenantName.trim()) {
      onNotify('Hãy nhập tên người thuê mới.');
      return;
    }

    const res = await transitionApartmentTenant({
      apartmentId: apartment.id,
      mode: tenantMoveMode,
      newTenantName,
      newTenantPhone,
      newTenantZaloName: newTenantZalo,
      newTenantNote,
      moveDate: tenantMoveDate,
    });

    setShowTenantMoveModal(false);
    setNewTenantName('');
    setNewTenantPhone('');
    setNewTenantZalo('');
    setNewTenantNote('');
    setPostMoveReminder(res);
    onNotify(
      tenantMoveMode === 'new_tenant'
        ? 'Đã lưu người thuê cũ vào lịch sử & tạo người thuê mới!'
        : 'Đã lưu khách thuê chuyển đi vào lịch sử thuê!'
    );
  }

  function openMessageForContact(ct?: Contact, customMsg?: string, subtitle?: string) {
    setMessageTarget({
      contact: ct,
      subtitle: subtitle || `${unitTitle} (${apartment?.project})`,
      initialMessage: customMsg,
    });
  }

  function openWelcomeMessage(ct: Contact, forOwner: boolean) {
    if (!apartment) return;
    const welcomeTpl = templates.find((t) => t.key === 'khach_moi_chuyen_den');
    const body = forOwner
      ? `Chào anh/chị ${ct.name}, em nghe căn ${unitTitle} (${apartment.project}) vừa đổi khách thuê. Nếu anh/chị cần em ghé kiểm tra tổng thể máy lọc nước hoặc thay lõi trước/khi khách mới vào ở thì nhắn em hỗ trợ nhé!`
      : renderTemplateString(
          welcomeTpl?.body ||
            'Chào anh/chị {ten}, em chuyên bảo trì máy lọc nước tại {du_an} và trước đây hay chăm sóc máy căn {ma_can}. Anh/chị mới dọn vào nếu cần kiểm tra nước hoặc thay bộ 3 lõi thô mới cho yên tâm sử dụng (trọn gói {gia_goi}) thì nhắn em ghé hỗ trợ nhanh nhé!',
          {
            ten: ct.name,
            ma_can: unitTitle,
            du_an: apartment.project,
            gia_goi: '300.000đ',
          }
        );
    openMessageForContact(
      ct,
      body,
      forOwner ? `Báo Chủ nhà căn ${unitTitle}` : `Chào Người thuê mới căn ${unitTitle}`
    );
  }

  function openMachineModal(existing?: Machine) {
    setMachineModal({ open: true, machine: existing });
  }

  function openMilestoneModal(machine: Machine, target: CoreGroup | 'purchase' = 'loi_tho') {
    const existing =
      target === 'purchase' ? machine.purchaseDate : machine.externalLastReplaced?.[target];
    setMilestoneEditor({
      machineId: machine.id,
      target,
      precision: existing?.precision ?? 'month',
      exactDate: existing?.precision === 'exact' ? existing.isoDate : today,
      month: existing?.isoDate ? String(Number(existing.isoDate.slice(5, 7))) : String(currentMonth),
      year: existing?.isoDate ? existing.isoDate.slice(0, 4) : String(currentYear),
    });
  }

  async function handleSaveMilestone(e: React.FormEvent) {
    e.preventDefault();
    if (!milestoneEditor) return;
    const approx = buildApproxDate({
      precision: milestoneEditor.precision,
      exactDate: milestoneEditor.exactDate,
      month: Number(milestoneEditor.month),
      year: Number(milestoneEditor.year),
    });
    if (!approx) {
      onNotify('Vui lòng nhập năm hợp lệ (2010–2035).');
      return;
    }
    await updateMachineMilestone({
      machineId: milestoneEditor.machineId,
      target: milestoneEditor.target,
      approxDate: approx,
    });
    setMilestoneEditor(null);
    onNotify('Đã lưu mốc thay lõi & tính lại hạn tự động!');
  }

  async function handleSaveReferrerSelection(refId: string) {
    if (!apartment) return;
    const nowISO = new Date().toISOString();
    await db.apartments.update(apartment.id, {
      defaultReferrerId: refId || undefined,
      updatedAt: nowISO,
    });
    if (primaryContact) {
      await db.contacts.update(primaryContact.id, {
        referrerId: refId || undefined,
        updatedAt: nowISO,
      });
    }
    setEditingReferrer(false);
    onNotify(refId ? 'Đã gắn người giới thiệu cho căn!' : 'Đã bỏ gắn người giới thiệu.');
  }

  async function handleCreateQuickReferrer() {
    if (!newRefName.trim()) {
      onNotify('Hãy nhập tên người giới thiệu.');
      return;
    }
    const newRef: Referrer = {
      id: newUUID(),
      name: newRefName.trim(),
      phone: normalizePhoneVN(newRefPhone) || undefined,
      customCommissionType: 'default',
      createdAt: new Date().toISOString(),
    };
    await db.referrers.put(newRef);
    setNewRefName('');
    setNewRefPhone('');
    setShowAddRefForm(false);
    await handleSaveReferrerSelection(newRef.id);
  }

  async function handleSaveQuickPhone() {
    if (!quickPhoneEdit) return;
    const cleaned = normalizePhoneVN(quickPhoneEdit.value);
    if (cleaned.length < 9) {
      onNotify('SĐT chưa hợp lệ (cần 9–11 số).');
      return;
    }
    await db.contacts.update(quickPhoneEdit.contactId, {
      phone: cleaned,
      updatedAt: new Date().toISOString(),
    });
    setQuickPhoneEdit(null);
    onNotify(`Đã lưu SĐT ${cleaned}!`);
  }

  async function handleConfirmDeleteApartment() {
    if (!apartment || deleting) return;
    setDeleting(true);
    try {
      await deleteApartmentCascade(apartment.id);
      onNotify(`Đã xóa vĩnh viễn căn ${unitTitle}.`);
      onBack();
    } finally {
      setDeleting(false);
      setDeleteStep(0);
    }
  }

  function formatEvalBaseDate(ev: CoreDueEvaluation, machine: Machine): string {
    if (ev.baseSource === 'job' && ev.baseDate) return formatDateVN(ev.baseDate);
    if (ev.baseSource === 'external') {
      return formatApproxDateVN(machine.externalLastReplaced?.[ev.coreGroup]);
    }
    if (ev.baseSource === 'purchase') {
      return formatApproxDateVN(machine.purchaseDate);
    }
    return 'Chưa có';
  }

  const primaryPhone = normalizePhoneVN(primaryContact?.phone);

  return (
    <div className="space-y-4 pb-8">
      {/* Thanh điều hướng trên cùng */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Danh sách căn
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowEditApt(true)}
            className="flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 active:bg-slate-50"
          >
            <Pencil className="h-3.5 w-3.5" />
            Sửa căn
          </button>
          <button
            type="button"
            onClick={() => setDeleteStep(1)}
            className="flex h-10 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700 active:bg-rose-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Xóa
          </button>
        </div>
      </div>

      {/* HỎI NHANH 1 CHẠM (Bổ sung dần): khi căn chưa rõ Chủ nhà / Khách thuê */}
      {isRoleUnknown && (
        <section className="rounded-3xl border border-amber-300 bg-amber-50 p-3.5 shadow-xs space-y-2.5">
          <div className="flex items-start gap-2 text-xs font-bold text-amber-950">
            <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              Căn này chưa rõ Chủ nhà hay Khách thuê
              {primaryContact ? ` (${primaryContact.name})` : ''} — chọn nhanh 1 chạm:
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleQuickAssignRole('chu_nha')}
              className="h-11 rounded-xl bg-sky-600 text-sm font-extrabold text-white shadow-xs active:bg-sky-700"
            >
              Là Chủ nhà
            </button>
            <button
              type="button"
              onClick={() => handleQuickAssignRole('khach_thue')}
              className="h-11 rounded-xl bg-violet-600 text-sm font-extrabold text-white shadow-xs active:bg-violet-700"
            >
              Là Khách thuê
            </button>
          </div>
        </section>
      )}

      {/* BANNER NHẮC LIÊN HỆ SAU KHI ĐỔI NGƯỜI THUÊ */}
      {postMoveReminder && (
        <section className="rounded-3xl border border-emerald-300 bg-emerald-50 p-4 shadow-xs space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="text-sm font-extrabold text-emerald-950">
              Nhắc liên hệ Chủ nhà & Người thuê mới!
            </div>
            <button
              type="button"
              onClick={() => setPostMoveReminder(null)}
              className="rounded-full bg-white/80 p-1 text-emerald-800"
              aria-label="Đóng nhắc"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-xs text-emerald-900 leading-relaxed">
            Đổi khách thuê là dịp tốt để kiểm tra máy với Chủ nhà và chào thay bộ 3 lõi thô mới cho Người thuê mới.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {postMoveReminder.ownerContact ? (
              <button
                type="button"
                onClick={() => openWelcomeMessage(postMoveReminder.ownerContact!, true)}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
              >
                <MessageCircle className="h-4 w-4" />
                Nhắn Chủ nhà
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openContactEditor('owner')}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-sky-300 bg-white px-3 text-xs font-bold text-sky-800"
              >
                + Thêm Chủ nhà
              </button>
            )}
            {postMoveReminder.newTenant && (
              <button
                type="button"
                onClick={() => openWelcomeMessage(postMoveReminder.newTenant!, false)}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-extrabold text-white active:bg-emerald-700"
              >
                <MessageCircle className="h-4 w-4" />
                Nhắn Người mới
              </button>
            )}
          </div>
        </section>
      )}

      {/* ĐẦU TRANG CHI TIẾT CĂN */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-black text-slate-900">{unitTitle}</h2>
            <span className="rounded-lg bg-sky-100 px-2.5 py-0.5 text-xs font-extrabold text-sky-800">
              {ROLE_LABELS[effectiveRole]}
            </span>
          </div>
          {apartment.unitCode &&
            apartment.normalizedUnitCode &&
            apartment.unitCode !== apartment.normalizedUnitCode && (
              <div className="mt-0.5 text-xs text-slate-400">
                Mã gốc trong sổ: {apartment.unitCode}
              </div>
            )}
          <div className="mt-1 text-sm font-semibold text-slate-700">
            {apartment.project}
            {apartment.detailAddress &&
            apartment.detailAddress !== unitTitle &&
            apartment.detailAddress !== apartment.unitCode
              ? ` • ${apartment.detailAddress}`
              : ''}
          </div>
          {apartment.notes && (
            <p className="mt-1.5 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
              {apartment.notes}
            </p>
          )}
        </div>

        {/* 4 Nút hành động chính: Nhắn / Gọi / Bản đồ / + Tạo việc */}
        <div className="grid grid-cols-4 gap-2 pt-1">
          <button
            type="button"
            onClick={() => openMessageForContact(primaryContact)}
            className="flex h-13 flex-col items-center justify-center gap-0.5 rounded-2xl bg-sky-600 text-white shadow-xs active:bg-sky-700"
          >
            <MessageCircle className="h-5 w-5" />
            <span className="text-[11px] font-extrabold">Nhắn</span>
          </button>

          {primaryPhone ? (
            <a
              href={`tel:${primaryPhone}`}
              className="flex h-13 flex-col items-center justify-center gap-0.5 rounded-2xl border border-emerald-200 bg-emerald-50 text-emerald-800 active:bg-emerald-100"
            >
              <Phone className="h-5 w-5" />
              <span className="text-[11px] font-extrabold">Gọi</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (primaryContact) {
                  setQuickPhoneEdit({ contactId: primaryContact.id, value: '' });
                } else {
                  openContactEditor('owner');
                }
              }}
              className="flex h-13 flex-col items-center justify-center gap-0.5 rounded-2xl border border-amber-200 bg-amber-50 text-amber-800 active:bg-amber-100"
            >
              <Phone className="h-5 w-5" />
              <span className="text-[11px] font-extrabold">+ SĐT</span>
            </button>
          )}

          <a
            href={buildGoogleMapsUrl(apartment)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-13 flex-col items-center justify-center gap-0.5 rounded-2xl border border-slate-200 bg-slate-50 text-slate-700 active:bg-slate-100"
          >
            <MapPin className="h-5 w-5" />
            <span className="text-[11px] font-extrabold">Bản đồ</span>
          </a>

          <button
            type="button"
            onClick={() =>
              onOpenQuickJob({
                apartmentId: apartment.id,
                machineId: aptMachines[0]?.id,
                contactId: primaryContact?.id,
              })
            }
            className="flex h-13 flex-col items-center justify-center gap-0.5 rounded-2xl bg-emerald-600 text-white shadow-xs active:bg-emerald-700"
          >
            <Plus className="h-5 w-5 stroke-[2.5]" />
            <span className="text-[11px] font-extrabold">Tạo việc</span>
          </button>
        </div>

        {/* Ô nhập SĐT nhanh khi bấm "+ SĐT" */}
        {quickPhoneEdit && (
          <div className="flex gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-2.5">
            <input
              type="tel"
              inputMode="tel"
              value={quickPhoneEdit.value}
              onChange={(e) => setQuickPhoneEdit({ ...quickPhoneEdit, value: e.target.value })}
              placeholder="Nhập SĐT khách (vd: 098...)"
              className="h-10 flex-1 rounded-xl border border-amber-300 bg-white px-3 text-sm font-bold"
            />
            <button
              type="button"
              onClick={handleSaveQuickPhone}
              className="h-10 rounded-xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white"
            >
              Lưu
            </button>
            <button
              type="button"
              onClick={() => setQuickPhoneEdit(null)}
              className="h-10 rounded-xl bg-white px-2.5 text-xs font-bold text-slate-500"
            >
              Hủy
            </button>
          </div>
        )}
      </section>

      {/* KHỐI NHÃN PHÂN LOẠI KHÁCH HÀNG (Chặng 6B.1: tách Công khai / Riêng tư, ẩn nhãn riêng tư mặc định) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900">Nhãn phân loại khách</h3>
          <span className="text-[11px] text-slate-400">Chạm để bật / tắt</span>
        </div>
        {(() => {
          const tagEval = evaluateApartmentTags({
            apartment,
            allApartments,
            machines: aptMachines,
            contacts,
            jobs: aptJobs,
            referrers,
            settings,
            todayISO: today,
          });
          const privateVisible = showPrivateTags || Boolean(settings.showPrivateTagsDefault);
          const activePrivateCount = PRIVATE_CUSTOMER_TAGS.filter((t) =>
            tagEval.effectiveTags.includes(t)
          ).length;

          const renderTagBtn = (tag: (typeof PUBLIC_CUSTOMER_TAGS)[number] | (typeof PRIVATE_CUSTOMER_TAGS)[number]) => {
            const active = tagEval.effectiveTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={async () => {
                  const next = toggleManualApartmentTag({
                    apartment,
                    tag,
                    currentlyActive: active,
                  });
                  await db.apartments.update(apartment.id, {
                    manualTags: next.manualTags,
                    removedAutoTags: next.removedAutoTags,
                  });
                  onNotify(
                    active
                      ? `Đã gỡ nhãn "${CUSTOMER_TAG_LABELS[tag]}" (sẽ không tự gắn lại).`
                      : `Đã gắn nhãn "${CUSTOMER_TAG_LABELS[tag]}".`
                  );
                }}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                  active
                    ? CUSTOMER_TAG_COLORS[tag]
                    : 'border-dashed border-slate-200 bg-slate-50 text-slate-400'
                }`}
              >
                {active ? '✓ ' : '+ '}
                {CUSTOMER_TAG_LABELS[tag]}
              </button>
            );
          };

          return (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {PUBLIC_CUSTOMER_TAGS.map((tag) => renderTagBtn(tag))}
              </div>

              <div className="border-t border-slate-100 pt-2">
                {!privateVisible ? (
                  <button
                    type="button"
                    onClick={() => setShowPrivateTags(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-slate-600 active:bg-slate-100"
                  >
                    Hiện nhãn riêng{activePrivateCount > 0 ? ` (${activePrivateCount})` : ''}
                  </button>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-500">
                        Nhãn riêng tư (chỉ nội bộ, không đưa vào tin gửi khách):
                      </span>
                      {!settings.showPrivateTagsDefault && (
                        <button
                          type="button"
                          onClick={() => setShowPrivateTags(false)}
                          className="text-[11px] font-bold text-slate-400 underline"
                        >
                          Ẩn lại
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {PRIVATE_CUSTOMER_TAGS.map((tag) => renderTagBtn(tag))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </section>

      {/* KHỐI CHỦ NHÀ (tách riêng) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <Home className="h-4 w-4" />
            </span>
            <h3 className="text-base font-extrabold text-slate-900">Chủ nhà</h3>
          </div>
          {ownerContact ? (
            <button
              type="button"
              onClick={() => openContactEditor('owner', ownerContact)}
              className="flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700"
            >
              <Pencil className="h-3.5 w-3.5" />
              Sửa
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openContactEditor('owner')}
              className="flex h-9 items-center gap-1 rounded-xl bg-sky-50 px-3 text-xs font-bold text-sky-700 border border-sky-200"
            >
              <Plus className="h-3.5 w-3.5" />
              Thêm Chủ nhà
            </button>
          )}
        </div>

        {ownerContact ? (
          <div className="rounded-2xl bg-slate-50 p-3 space-y-1.5 text-sm">
            <div className="font-bold text-slate-900">{ownerContact.name}</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
              <span>
                SĐT:{' '}
                <strong className={ownerContact.phone ? 'text-emerald-700' : 'text-amber-700'}>
                  {ownerContact.phone || 'Chưa có'}
                </strong>
              </span>
              {ownerContact.zaloName && (
                <span>
                  Tên Zalo: <strong className="text-sky-700">{ownerContact.zaloName}</strong>
                </span>
              )}
            </div>
            {ownerContact.notes && (
              <div className="text-xs text-slate-500">Ghi chú: {ownerContact.notes}</div>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => openMessageForContact(ownerContact, undefined, `Nhắn Chủ nhà • ${unitTitle}`)}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-bold text-white"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Nhắn Chủ nhà
              </button>
              {ownerContact.phone && (
                <a
                  href={`tel:${normalizePhoneVN(ownerContact.phone)}`}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800"
                >
                  <Phone className="h-3.5 w-3.5" />
                  Gọi
                </a>
              )}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Chưa lưu riêng thông tin Chủ nhà (kể cả khi không ở trực tiếp vẫn nên lưu để báo khi đến hạn lõi RO / Chức năng).
          </p>
        )}
      </section>

      {/* KHỐI NGƯỜI ĐANG THUÊ (tách riêng) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
              <Users className="h-4 w-4" />
            </span>
            <h3 className="text-base font-extrabold text-slate-900">Người đang thuê</h3>
          </div>
          {tenantContact ? (
            <button
              type="button"
              onClick={() => openContactEditor('tenant', tenantContact)}
              className="flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700"
            >
              <Pencil className="h-3.5 w-3.5" />
              Sửa
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openContactEditor('tenant')}
              className="flex h-9 items-center gap-1 rounded-xl bg-violet-50 px-3 text-xs font-bold text-violet-700 border border-violet-200"
            >
              <Plus className="h-3.5 w-3.5" />
              Thêm người thuê
            </button>
          )}
        </div>

        {tenantContact ? (
          <div className="rounded-2xl bg-slate-50 p-3 space-y-1.5 text-sm">
            <div className="font-bold text-slate-900">{tenantContact.name}</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
              <span>
                SĐT:{' '}
                <strong className={tenantContact.phone ? 'text-emerald-700' : 'text-amber-700'}>
                  {tenantContact.phone || 'Chưa có'}
                </strong>
              </span>
              {tenantContact.zaloName && (
                <span>
                  Tên Zalo: <strong className="text-sky-700">{tenantContact.zaloName}</strong>
                </span>
              )}
            </div>
            {tenantContact.notes && (
              <div className="text-xs text-slate-500">Ghi chú: {tenantContact.notes}</div>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  openMessageForContact(tenantContact, undefined, `Nhắn Khách thuê • ${unitTitle}`)
                }
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-violet-600 text-xs font-bold text-white"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Nhắn Người thuê
              </button>
              {tenantContact.phone && (
                <a
                  href={`tel:${normalizePhoneVN(tenantContact.phone)}`}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800"
                >
                  <Phone className="h-3.5 w-3.5" />
                  Gọi
                </a>
              )}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Hiện chưa ghi nhận người thuê (Chủ nhà đang ở hoặc chưa cập nhật).
          </p>
        )}

        {/* Nút Khách thuê chuyển đi / Có người thuê mới */}
        <button
          type="button"
          onClick={() => {
            setTenantMoveMode('new_tenant');
            setTenantMoveDate(todayISO());
            setShowTenantMoveModal(true);
          }}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl border border-violet-300 bg-violet-50 text-xs font-extrabold text-violet-900 active:bg-violet-100"
        >
          <UserPlus className="h-4 w-4" />
          Khách thuê chuyển đi / Có người thuê mới
        </button>

        {/* Lịch sử người thuê cũ */}
        {pastTenants.length > 0 && (
          <div className="border-t border-slate-100 pt-2">
            <button
              type="button"
              onClick={() => setShowPastTenants((v) => !v)}
              className="flex w-full items-center justify-between text-xs font-bold text-slate-500"
            >
              <span className="flex items-center gap-1.5">
                <History className="h-3.5 w-3.5" />
                Lịch sử người thuê trước đây ({pastTenants.length})
              </span>
              <ChevronDown
                className={`h-4 w-4 transition-transform ${showPastTenants ? 'rotate-180' : ''}`}
              />
            </button>
            {showPastTenants && (
              <div className="mt-2 space-y-1.5">
                {pastTenants.map((rec, idx) => {
                  const ct = contactById.get(rec.contactId);
                  return (
                    <div
                      key={`${rec.contactId}-${idx}`}
                      className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600"
                    >
                      <div className="font-bold text-slate-800">
                        {ct?.name || 'Người thuê cũ'}
                        {ct?.phone ? ` • ${ct.phone}` : ''}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {rec.fromDate ? `Từ ${formatDateVN(rec.fromDate)}` : 'Trước đây'} →{' '}
                        {rec.toDate ? `đến ${formatDateVN(rec.toDate)}` : 'đã chuyển đi'}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* KHỐI MÁY LỌC NƯỚC (hỗ trợ nhiều máy) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <Droplets className="h-4 w-4" />
            </span>
            <h3 className="text-base font-extrabold text-slate-900">
              Máy lọc nước ({aptMachines.length})
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {onOpenSellMachine && (
              <button
                type="button"
                onClick={() => onOpenSellMachine(apartment.id)}
                className="flex h-9 items-center gap-1 rounded-xl bg-emerald-600 px-2.5 text-xs font-extrabold text-white active:bg-emerald-700"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                Bán máy
              </button>
            )}
            <button
              type="button"
              onClick={() => openMachineModal()}
              className="flex h-9 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
            >
              <Plus className="h-3.5 w-3.5" />
              Thêm máy
            </button>
          </div>
        </div>

        {aptMachines.length === 0 ? (
          <p className="text-xs text-slate-500">Chưa có máy nào — bấm "+ Thêm máy" để thêm.</p>
        ) : (
          <div className="space-y-3.5">
            {aptMachines.map((machine, mIdx) => {
              const evals = coreSummary.evaluationsByMachine.get(machine.id) ?? [];
              const missingAny = evals.some((ev) => ev.bucket === 'thieu_moc');
              const tdsHealth = evaluateMachineTdsHealth({
                machineId: machine.id,
                jobs: aptJobs,
                settings,
              });
              const hasAnyLegacyUncertain = tdsHealth.seriesByField.tdsAfterRo.some(
                (pt) => pt.isLegacyUncertain
              );

              return (
                <div
                  key={machine.id}
                  className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3"
                >
                  {/* Header máy */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {aptMachines.length > 1 && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            Máy {mIdx + 1}
                          </span>
                        )}
                        <span className="text-base font-extrabold text-slate-900">
                          {formatMachineDisplayName(machine)}
                        </span>
                        {machine.coreCount && (
                          <span className="rounded-md bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-800">
                            {machine.coreCount} lõi
                          </span>
                        )}
                      </div>
                      {isMachineMissingBrandOrType(machine) && (
                        <button
                          type="button"
                          onClick={() => openMachineModal(machine)}
                          className="mt-1.5 inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-extrabold text-amber-900 active:bg-amber-100"
                        >
                          <Pencil className="h-3 w-3" />
                          Máy chưa rõ hãng/loại — Bổ sung ngay
                        </button>
                      )}
                      <div className="mt-0.5 text-xs text-slate-500">
                        Ngày mua/lắp:{' '}
                        <strong className="text-slate-700">
                          {machine.purchaseDate
                            ? formatApproxDateVN(machine.purchaseDate)
                            : machine.purchaseNote || 'Chưa rõ'}
                        </strong>
                      </div>
                      {machine.notes && (
                        <div className="mt-0.5 text-xs text-slate-500">{machine.notes}</div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => openMachineModal(machine)}
                      className="flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700"
                    >
                      <Pencil className="h-3 w-3" />
                      Sửa
                    </button>
                  </div>

                  {/* 3 nhóm lõi: Thô / Chức năng / RO */}
                  <div className="space-y-2">
                    {evals.map((ev) => (
                      <div
                        key={ev.coreGroup}
                        className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-extrabold text-slate-900">
                            {CORE_GROUP_LABELS[ev.coreGroup]}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${CORE_BUCKET_BADGE[ev.bucket]}`}
                          >
                            {ev.bucket === 'thieu_moc'
                              ? 'Thiếu mốc'
                              : ev.bucket === 'chua_den_han'
                                ? 'Còn hạn'
                                : formatOverdueLabel(ev)}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-xs text-slate-600">
                          <div>
                            Thay gần nhất:{' '}
                            <strong className="text-slate-900">
                              {formatEvalBaseDate(ev, machine)}
                            </strong>
                          </div>
                          <div>
                            Hạn tiếp theo:{' '}
                            <strong className="text-slate-900">
                              {ev.dueDate ? formatDateVN(ev.dueDate) : '—'}
                            </strong>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <span className="text-[11px] text-slate-500">
                            Nguồn mốc: <strong className="text-slate-700">{SOURCE_LABEL[ev.baseSource]}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => openMilestoneModal(machine, ev.coreGroup)}
                            className="rounded-lg bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-700 border border-sky-200 active:bg-sky-100"
                          >
                            Nhập mốc
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Biểu đồ chỉ số TDS 3 nhóm theo đúng thứ tự chuẩn (Chặng 6B.2) */}
                  {tdsHealth.readings.length > 0 && (
                    <div className="rounded-2xl border border-cyan-200 bg-cyan-50/60 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-extrabold text-cyan-900">
                          <Droplets className="h-3.5 w-3.5 text-cyan-600" />
                          Lịch sử chỉ số TDS ({tdsHealth.readings.length} lần)
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {tdsHealth.needsRoCheck && (
                            <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                              {tdsHealth.warningLabel}
                            </span>
                          )}
                          {tdsHealth.functionalAbnormal && (
                            <span className="rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                              {tdsHealth.functionalNote}
                            </span>
                          )}
                        </div>
                      </div>

                      {tdsHealth.warningDetail && (
                        <p className="rounded-xl bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-[11px] font-semibold text-rose-800">
                          {tdsHealth.warningDetail} {tdsHealth.consultationSuggestion}
                        </p>
                      )}

                      {tdsHealth.functionalAbnormal && tdsHealth.functionalNoteDetail && (
                        <p className="rounded-xl bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">
                          {tdsHealth.functionalNote}: {tdsHealth.functionalNoteDetail}
                        </p>
                      )}

                      {TDS_FIELD_ORDER.map((fieldKey, idx) => {
                        const points = tdsHealth.seriesByField[fieldKey];
                        if (points.length === 0) return null;
                        const fieldMax = Math.max(
                          fieldKey === 'tdsFeed' ? 150 : 60,
                          fieldKey === 'tdsAfterRo' ? settings.tdsMaxThreshold ?? 50 : 0,
                          ...points.map((p) => p.value)
                        );
                        const baseline =
                          fieldKey === 'tdsAfterRo'
                            ? tdsHealth.baselineRo
                            : fieldKey === 'tdsAfterFunctional'
                              ? tdsHealth.baselineFunctional
                              : undefined;
                        return (
                          <div
                            key={fieldKey}
                            className="rounded-xl border border-cyan-100 bg-white/85 p-2 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px]">
                              <span className="font-extrabold text-cyan-950">
                                {idx + 1}. {TDS_FIELD_LABELS[fieldKey]} ({points.length})
                              </span>
                              {baseline !== undefined && (
                                <span className="font-semibold text-slate-500">
                                  Mốc nền: {baseline} ppm
                                </span>
                              )}
                            </div>
                            <div className="flex items-end gap-2 overflow-x-auto pt-1 pb-0.5">
                              {points.slice(-8).map((pt) => {
                                const pct = Math.max(
                                  12,
                                  Math.min(100, Math.round((pt.value / fieldMax) * 100))
                                );
                                // CHỈ ô Nước sau lõi RO mới cảnh báo đỏ màng RO (và bỏ qua ngưỡng tuyệt đối với dữ liệu cờ cũ!)
                                const isRoAlertBar =
                                  fieldKey === 'tdsAfterRo' &&
                                  ((!pt.isLegacyUncertain &&
                                    pt.value > (settings.tdsMaxThreshold ?? 50)) ||
                                    (tdsHealth.needsRoCheck &&
                                      tdsHealth.latestRo?.jobId === pt.jobId));
                                const isFunctionalNoteBar =
                                  fieldKey === 'tdsAfterFunctional' &&
                                  tdsHealth.functionalAbnormal &&
                                  tdsHealth.latestFunctional?.jobId === pt.jobId;
                                const isLegacyBar =
                                  fieldKey === 'tdsAfterRo' && Boolean(pt.isLegacyUncertain);

                                const valueColor = isRoAlertBar
                                  ? 'text-rose-600'
                                  : isLegacyBar || isFunctionalNoteBar
                                    ? 'text-amber-700'
                                    : fieldKey === 'tdsFeed'
                                      ? 'text-slate-700'
                                      : 'text-cyan-800';
                                const barStyle = isRoAlertBar
                                  ? 'bg-rose-500'
                                  : isLegacyBar
                                    ? 'bg-amber-400 border border-dashed border-amber-700'
                                    : isFunctionalNoteBar
                                      ? 'bg-amber-500'
                                      : fieldKey === 'tdsFeed'
                                        ? 'bg-slate-400'
                                        : 'bg-cyan-500';
                                return (
                                  <div
                                    key={`${fieldKey}_${pt.jobId}`}
                                    className="flex min-w-[46px] flex-col items-center gap-0.5"
                                    title={
                                      isLegacyBar
                                        ? `${pt.value} ppm — ${TDS_LEGACY_UNCERTAIN_NOTE}`
                                        : `${pt.value} ppm`
                                    }
                                  >
                                    <span className={`text-[10px] font-black ${valueColor}`}>
                                      {pt.value}
                                      {isLegacyBar ? '?' : ''}
                                    </span>
                                    <div className="flex h-12 w-6 items-end rounded-md bg-cyan-50/70 p-0.5 border border-cyan-100">
                                      <div
                                        style={{ height: `${pct}%` }}
                                        className={`w-full rounded-xs ${barStyle}`}
                                      />
                                    </div>
                                    <span className="text-[9px] font-semibold text-slate-500">
                                      {formatDateVN(pt.date).slice(0, 5)}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}

                      {hasAnyLegacyUncertain && (
                        <p className="text-[10px] font-semibold text-amber-800">
                          ? Cột màu vàng viền đứt: {TDS_LEGACY_UNCERTAIN_NOTE} (không áp dụng ngưỡng tuyệt đối).
                        </p>
                      )}
                    </div>
                  )}

                  {/* Nút chung Nhập mốc thay lõi */}
                  <button
                    type="button"
                    onClick={() => openMilestoneModal(machine, 'loi_tho')}
                    className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-sky-300 bg-white text-xs font-extrabold text-sky-800 active:bg-sky-50"
                  >
                    <Calendar className="h-4 w-4" />
                    Nhập mốc thay lõi / ngày mua máy
                  </button>

                  {/* Thiếu mốc -> hiện câu gợi ý hỏi khách + nút chép nhanh & mở ô nhập mốc */}
                  {missingAny && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
                      <div className="text-xs font-bold text-amber-950">
                        Máy đang thiếu mốc thay lõi — câu gợi ý hỏi khách:
                      </div>
                      <p className="rounded-lg bg-white/90 px-2.5 py-2 text-xs italic text-slate-800 border border-amber-200/70">
                        "{MISSING_MILESTONE_QUESTION}"
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyToClipboard(MISSING_MILESTONE_QUESTION);
                            onNotify(ok ? 'Đã chép câu hỏi gửi khách!' : 'Không thể chép.');
                          }}
                          className="flex h-9 items-center justify-center gap-1 rounded-xl border border-amber-300 bg-white text-xs font-bold text-amber-900"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Chép câu hỏi
                        </button>
                        <button
                          type="button"
                          onClick={() => openMilestoneModal(machine, 'purchase')}
                          className="flex h-9 items-center justify-center gap-1 rounded-xl bg-amber-600 text-xs font-extrabold text-white"
                        >
                          <Calendar className="h-3.5 w-3.5" />
                          Nhập mốc ngay
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* KHỐI NGƯỜI GIỚI THIỆU GẮN VỚI CĂN / KHÁCH */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
              <UserCheck className="h-4 w-4" />
            </span>
            <h3 className="text-base font-extrabold text-slate-900">Người giới thiệu</h3>
          </div>
          <button
            type="button"
            onClick={() => setEditingReferrer((v) => !v)}
            className="flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700"
          >
            {currentReferrer ? 'Đổi' : '+ Gắn NGT'}
          </button>
        </div>

        {currentReferrer ? (
          <div className="rounded-2xl bg-emerald-50/70 border border-emerald-200 p-3 text-sm">
            <div className="font-bold text-emerald-950">{currentReferrer.name}</div>
            <div className="mt-0.5 text-xs text-emerald-800">
              {currentReferrer.phone ? `SĐT: ${currentReferrer.phone} • ` : ''}
              Lưu vĩnh viễn trên hồ sơ căn (khi khách quay lại app sẽ hỏi có tính hoa hồng không).
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Chưa gắn người giới thiệu cho căn này.</p>
        )}

        {editingReferrer && (
          <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => handleSaveReferrerSelection('')}
                className={`rounded-full px-3 py-1.5 text-xs font-bold ${
                  !currentReferrerId
                    ? 'bg-slate-800 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                Không có
              </button>
              {referrers.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => handleSaveReferrerSelection(r.id)}
                  className={`rounded-full px-3 py-1.5 text-xs font-bold ${
                    currentReferrerId === r.id
                      ? 'bg-emerald-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  {r.name}
                </button>
              ))}
            </div>

            {!showAddRefForm ? (
              <button
                type="button"
                onClick={() => setShowAddRefForm(true)}
                className="text-xs font-bold text-sky-700 underline"
              >
                + Thêm người giới thiệu mới vào danh bạ
              </button>
            ) : (
              <div className="space-y-2 border-t border-slate-200 pt-2">
                <input
                  type="text"
                  value={newRefName}
                  onChange={(e) => setNewRefName(e.target.value)}
                  placeholder="Tên người giới thiệu"
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                />
                <div className="flex gap-2">
                  <input
                    type="tel"
                    inputMode="tel"
                    value={newRefPhone}
                    onChange={(e) => setNewRefPhone(e.target.value)}
                    placeholder="SĐT (tùy chọn)"
                    className="h-10 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                  />
                  <button
                    type="button"
                    onClick={handleCreateQuickReferrer}
                    className="h-10 rounded-xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white"
                  >
                    Thêm & Gắn
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* KHỐI ẢNH HIỆN TRẠNG CĂN HỘ */}
      <PhotoGallery
        apartmentId={apartment.id}
        machineId={aptMachines[0]?.id}
        title="Ảnh hiện trạng"
        shareCaption={`Ảnh hiện trạng máy lọc nước căn ${unitTitle} (${apartment.project})`}
        onNotify={onNotify}
      />

      {/* KHỐI LỊCH SỬ VIỆC (mới nhất trên cùng, bấm vào mở sửa việc) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
              <Wrench className="h-4 w-4" />
            </span>
            <h3 className="text-base font-extrabold text-slate-900">
              Lịch sử việc ({sortedJobs.length})
            </h3>
          </div>
          <button
            type="button"
            onClick={() =>
              onOpenQuickJob({
                apartmentId: apartment.id,
                machineId: aptMachines[0]?.id,
                contactId: primaryContact?.id,
              })
            }
            className="flex h-9 items-center gap-1 rounded-xl bg-emerald-50 px-3 text-xs font-bold text-emerald-800 border border-emerald-200"
          >
            <Plus className="h-3.5 w-3.5" />
            Tạo việc
          </button>
        </div>

        {sortedJobs.length === 0 ? (
          <p className="text-xs text-slate-500">Chưa có công việc nào tại căn này.</p>
        ) : (
          <div className="space-y-2">
            {sortedJobs.map((job) => {
              const displayDate = job.executionDate || job.scheduledDate || job.contactDate;
              const servicesText =
                job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Dịch vụ máy lọc nước';
              const itemsText =
                job.items.length > 0
                  ? job.items.map((it) => `${it.name}${it.quantity > 1 ? ` x${it.quantity}` : ''}`).join(', ')
                  : job.coreGroupsReplaced.map((cg) => CORE_GROUP_LABELS[cg]).join(', ');

              return (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => onOpenQuickJob({ jobId: job.id })}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50/70 p-3 text-left active:bg-sky-50 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-800">
                      {formatDateVN(displayDate)}
                      {job.stt ? ` • #${job.stt}` : ''}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${JOB_STATUS_COLOR[job.status]}`}
                    >
                      {STATUS_LABELS[job.status]}
                    </span>
                  </div>
                  <div className="text-sm font-bold text-slate-900">{servicesText}</div>
                  {itemsText && <div className="text-xs text-slate-600">{itemsText}</div>}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                    <span className="font-bold text-emerald-700">
                      Thu: {formatMoney(job.collectedAmount)}
                    </span>
                    <span className="text-slate-500">
                      Lãi: <strong className="text-slate-800">{formatMoney(job.profit)}</strong> • Bấm để sửa
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* MODAL SỬA CĂN */}
      {showEditApt && (
        <ApartmentFormModal
          apartment={apartment}
          onClose={() => setShowEditApt(false)}
          onSaved={() => setShowEditApt(false)}
          onNotify={onNotify}
        />
      )}

      {/* MODAL SỬA / THÊM CHỦ NHÀ HOẶC NGƯỜI ĐANG THUÊ */}
      {contactEditor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <form
            onSubmit={handleSaveContactEditor}
            className="w-full max-w-md rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-900">
                {contactEditor.contactId ? 'Sửa thông tin' : 'Thêm'}{' '}
                {contactEditor.slot === 'owner' ? 'Chủ nhà' : 'Người đang thuê'}
              </h3>
              <button
                type="button"
                onClick={() => setContactEditor(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Tên người liên hệ *</label>
              <input
                type="text"
                value={contactEditor.name}
                onChange={(e) => setContactEditor({ ...contactEditor, name: e.target.value })}
                placeholder="Ví dụ: Chị Trúc"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Số điện thoại</label>
              <input
                type="tel"
                inputMode="tel"
                value={contactEditor.phone}
                onChange={(e) => setContactEditor({ ...contactEditor, phone: e.target.value })}
                placeholder="Ví dụ: 0983..."
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-bold text-slate-600">
                  Tên Zalo (nên giống tên gợi nhớ trong Zalo)
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setContactEditor({
                      ...contactEditor,
                      zaloName: buildZaloAutoKeyword({
                        name: contactEditor.name,
                        apartment,
                        template: settings.zaloSearchTemplate,
                        unitFormat: settings.zaloUnitFormat,
                      }),
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-700"
                >
                  <Sparkles className="h-3 w-3" />
                  Dùng mẫu tự động
                </button>
              </div>
              <input
                type="text"
                value={contactEditor.zaloName}
                onChange={(e) => setContactEditor({ ...contactEditor, zaloName: e.target.value })}
                placeholder="Ví dụ: Trúc A2.23.08"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Ghi chú</label>
              <textarea
                rows={2}
                value={contactEditor.notes}
                onChange={(e) => setContactEditor({ ...contactEditor, notes: e.target.value })}
                placeholder="Giờ tiện liên hệ, lưu ý..."
                className="w-full rounded-xl border border-slate-300 p-2.5 text-sm"
              />
            </div>

            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu thông tin
            </button>
          </form>
        </div>
      )}

      {/* MODAL KHÁCH THUÊ CHUYỂN ĐI / CÓ NGƯỜI THUÊ MỚI */}
      {showTenantMoveModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <form
            onSubmit={handleConfirmTenantMove}
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-900">Đổi người thuê căn {unitTitle}</h3>
              <button
                type="button"
                onClick={() => setShowTenantMoveModal(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {tenantContact && (
              <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
                Người thuê cũ <strong>{tenantContact.name}</strong> sẽ được lưu vào Lịch sử thuê (không mất dữ liệu cũ).
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTenantMoveMode('new_tenant')}
                className={`h-11 rounded-xl border text-xs font-extrabold ${
                  tenantMoveMode === 'new_tenant'
                    ? 'border-violet-600 bg-violet-50 text-violet-900'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                Có người thuê mới
              </button>
              <button
                type="button"
                onClick={() => setTenantMoveMode('moved_out_only')}
                className={`h-11 rounded-xl border text-xs font-extrabold ${
                  tenantMoveMode === 'moved_out_only'
                    ? 'border-violet-600 bg-violet-50 text-violet-900'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                Chỉ chuyển đi (trống)
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Ngày chuyển</label>
              <input
                type="date"
                value={tenantMoveDate}
                onChange={(e) => setTenantMoveDate(e.target.value)}
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
              />
            </div>

            {tenantMoveMode === 'new_tenant' && (
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">
                    Tên người thuê mới *
                  </label>
                  <input
                    type="text"
                    value={newTenantName}
                    onChange={(e) => setNewTenantName(e.target.value)}
                    placeholder="Ví dụ: Anh Minh"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-600">SĐT</label>
                    <input
                      type="tel"
                      inputMode="tel"
                      value={newTenantPhone}
                      onChange={(e) => setNewTenantPhone(e.target.value)}
                      placeholder="09..."
                      className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-600">Tên Zalo</label>
                    <input
                      type="text"
                      value={newTenantZalo}
                      onChange={(e) => setNewTenantZalo(e.target.value)}
                      placeholder="Tên gợi nhớ Zalo"
                      className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">Ghi chú</label>
                  <input
                    type="text"
                    value={newTenantNote}
                    onChange={(e) => setNewTenantNote(e.target.value)}
                    placeholder="Ví dụ: Mới dọn vào đầu tháng"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-violet-600 text-base font-extrabold text-white"
            >
              <Check className="h-5 w-5" />
              Lưu & Hiện nhắc liên hệ
            </button>
          </form>
        </div>
      )}

      {/* MODAL THÊM / SỬA MÁY (dùng chung MachineFormModal có Loại máy & gợi ý Model) */}
      {machineModal?.open && (
        <MachineFormModal
          apartmentId={apartment.id}
          machine={machineModal.machine}
          onClose={() => setMachineModal(null)}
          onSaved={() => setMachineModal(null)}
          onNotify={onNotify}
        />
      )}

      {/* MODAL NHẬP MỐC THAY LÕI (cho nhập Tháng/Năm, Chỉ Năm hoặc Ngày cụ thể) */}
      {milestoneEditor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <form
            onSubmit={handleSaveMilestone}
            className="w-full max-w-md rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-900">Nhập mốc thay lõi</h3>
              <button
                type="button"
                onClick={() => setMilestoneEditor(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-600">Áp dụng cho</label>
              <div className="grid grid-cols-2 gap-1.5">
                {[...ALL_CORE_GROUPS, 'purchase' as const].map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setMilestoneEditor({ ...milestoneEditor, target: t })}
                    className={`h-10 rounded-xl px-2 text-xs font-bold ${
                      milestoneEditor.target === t
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {t === 'purchase' ? 'Ngày mua / lắp máy' : CORE_GROUP_LABELS[t]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-600">
                Kiểu mốc thời gian
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { key: 'month', label: 'Tháng / Năm' },
                    { key: 'year', label: 'Chỉ Năm' },
                    { key: 'exact', label: 'Ngày cụ thể' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setMilestoneEditor({ ...milestoneEditor, precision: p.key })}
                    className={`h-10 rounded-xl text-xs font-bold ${
                      milestoneEditor.precision === p.key
                        ? 'bg-emerald-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {milestoneEditor.precision === 'month' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-500">Tháng</label>
                  <select
                    value={milestoneEditor.month}
                    onChange={(e) =>
                      setMilestoneEditor({ ...milestoneEditor, month: e.target.value })
                    }
                    className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base font-bold"
                  >
                    {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                      <option key={m} value={m}>
                        Tháng {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-500">Năm</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={milestoneEditor.year}
                    onChange={(e) =>
                      setMilestoneEditor({ ...milestoneEditor, year: e.target.value })
                    }
                    className="h-12 w-full rounded-xl border border-slate-300 px-3 text-base font-bold"
                  />
                </div>
              </div>
            )}

            {milestoneEditor.precision === 'year' && (
              <div>
                <label className="mb-1 block text-xs text-slate-500">Năm thay / mua (ước tính giữa năm)</label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={milestoneEditor.year}
                  onChange={(e) =>
                    setMilestoneEditor({ ...milestoneEditor, year: e.target.value })
                  }
                  placeholder="Ví dụ: 2024"
                  className="h-12 w-full rounded-xl border border-slate-300 px-3 text-base font-bold"
                />
              </div>
            )}

            {milestoneEditor.precision === 'exact' && (
              <div>
                <label className="mb-1 block text-xs text-slate-500">Chọn ngày</label>
                <input
                  type="date"
                  value={milestoneEditor.exactDate}
                  onChange={(e) =>
                    setMilestoneEditor({ ...milestoneEditor, exactDate: e.target.value })
                  }
                  className="h-12 w-full rounded-xl border border-slate-300 px-3 text-base font-bold"
                />
              </div>
            )}

            <p className="text-xs text-slate-500">
              {milestoneEditor.target === 'purchase'
                ? 'Ngày mua máy sẽ dùng làm mốc ước tính cho mọi nhóm lõi chưa có lịch sử thay.'
                : 'Mốc thay bởi người khác sẽ dùng làm mốc ước tính nếu chưa có lần thay qua mình mới hơn.'}
            </p>

            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu mốc & Tính hạn
            </button>
          </form>
        </div>
      )}

      {/* XÁC NHẬN XÓA CĂN 2 LẦN */}
      {deleteStep > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-600">
                <AlertTriangle className="h-6 w-6" />
              </span>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {deleteStep === 1
                    ? `Xóa căn ${unitTitle}? (Bước 1/2)`
                    : `Xác nhận lần cuối! (Bước 2/2)`}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {deleteStep === 1
                    ? `Thao tác này sẽ xóa căn hộ ${unitTitle} (${apartment.project}) cùng ${aptMachines.length} máy lọc nước và ${aptJobs.length} công việc liên quan.`
                    : `Dữ liệu căn ${unitTitle} sẽ bị xóa vĩnh viễn khỏi điện thoại và không thể hoàn tác. Bạn chắc chắn muốn xóa?`}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDeleteStep(0)}
                className="h-11 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700"
              >
                Hủy bỏ
              </button>
              {deleteStep === 1 ? (
                <button
                  type="button"
                  onClick={() => setDeleteStep(2)}
                  className="h-11 rounded-xl bg-amber-600 text-sm font-extrabold text-white"
                >
                  Tiếp tục xóa
                </button>
              ) : (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleConfirmDeleteApartment}
                  className="h-11 rounded-xl bg-rose-600 text-sm font-extrabold text-white disabled:opacity-60"
                >
                  {deleting ? 'Đang xóa...' : 'Xóa vĩnh viễn'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* KHUNG NHẮN 2 CHẠM */}
      {messageTarget && (
        <MessageSheet
          contact={messageTarget.contact}
          apartment={apartment}
          titleSubtitle={messageTarget.subtitle}
          initialMessage={messageTarget.initialMessage}
          templates={templates}
          packages={packages}
          materials={materials}
          onClose={() => setMessageTarget(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
