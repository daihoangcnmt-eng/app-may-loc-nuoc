import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarPlus,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Clock,
  Droplets,
  Eye,
  EyeOff,
  FileImage,
  Loader2,
  Mic,
  Minus,
  MoreHorizontal,
  Navigation,
  Pencil,
  Plus,
  QrCode,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  Apartment,
  Contact,
  ContactRole,
  CoreGroup,
  CustomerSource,
  Job,
  JobItem,
  JobStatus,
  Machine,
  MachineProduct,
  Material,
  PaymentEntry,
  PaymentMethod,
  PaymentStatus,
  Referrer,
  ServicePackage,
  ServiceType,
  TdsFieldKey,
} from '../types/models';
import { normalizeUnitCode } from '../utils/unitCode';
import { buildZaloAutoKeyword, normalizePhoneVN } from '../utils/zalo';
import { getLocalDeviceId, newUUID } from '../utils/uuid';
import { getSessionShowCostProfit, toggleSessionShowCostProfit } from '../utils/jobCostVisibility';
import { addJobToInquiryBookInDb } from '../utils/inquiryActions';
import {
  findMatchingApartmentByUnitAndProject,
  getLegacyMigratedInquiryId,
  LEGACY_INQUIRY_JOB_STATUSES,
} from '../utils/inquiryEngine';
import { saveQuickJobAtomically } from '../utils/jobPersistence';
import {
  CORE_GROUP_LABELS,
  formatDateVN,
  formatMoney,
  MATERIAL_GROUP_LABELS,
  ROLE_LABELS,
  SERVICE_LABELS,
  SOURCE_LABELS,
  STATUS_LABELS,
  todayISO,
} from '../utils/format';
import { softDeleteJobWithStockRefund } from '../utils/inventoryActions';
import {
  computeInventorySnapshot,
  getLatestStockAudit,
  getPackageComponents,
  isDateBeforeAuditBaseline,
} from '../utils/inventoryEngine';
import {
  checkScheduleConflicts,
  getDefaultDurationForServices,
  QUICK_TIME_GROUPS,
  suggestAvailableSlots,
} from '../utils/scheduler';
import { buildCalendarEventFromJob, launchAddToCalendar } from '../utils/calendar';
import { getRecentlyPostedGroups } from '../utils/socialPostEngine';
import {
  formatMachineDisplayName,
  isMachineIncompleteForForm,
} from '../data/machinePresets';
import { MachineFormModal } from './MachineFormModal';
import { PhotoCaptureModal } from './PhotoCaptureModal';
import { PhotoGallery } from './PhotoGallery';
import { VietQrModal } from './VietQrModal';
import { ServiceReceiptModal } from './ServiceReceiptModal';
import { TroubleshooterModal } from './TroubleshooterModal';
import { getAiAvailability, runTdsReaderAI } from '../ai/aiActions';
import { compressImageForAI } from '../utils/photoUtils';
import {
  createDefaultNewJobPaymentStatus,
  derivePaymentFieldsFromHistory,
  getActivePaymentEntries,
  materializeJobPayments,
  PAYMENT_METHOD_LABELS,
  PAYMENT_SOURCE_LABELS,
  PAYMENT_STATUS_LABELS,
} from '../utils/paymentEngine';
import {
  evaluateSingleTdsPreview,
  resolveJobTdsValues,
  TDS_FIELD_LABELS,
  TDS_FIELD_ORDER,
  TDS_LEGACY_UNCERTAIN_NOTE,
} from '../utils/tdsEngine';
import {
  buildDefaultJobItemForCoreGroup,
  buildJobItemsForPackage,
  type DefaultCoreSlot,
} from '../utils/defaultCoreMaterials';
import { buildDefaultTransferNote } from '../utils/vietqr';
import {
  filterPackagesForServices,
  hasUnsavedQuickJobDraft,
  SECONDARY_JOB_STATUSES,
  selectRecentApartmentsForPicker,
} from '../utils/quickJobFormHelper';
import {
  mergeInspectionFindings,
  normalizeInspectionFindings,
  sanitizeInspectionFindingLine,
} from '../utils/inspectionFindingsHelper';
import type { QuickJobPrefill } from './TodayView';

interface QuickJobFormProps {
  prefill?: QuickJobPrefill;
  onDone: (info?: { savedDoneJob?: Job }) => void;
  onCancel?: () => void;
  onOpenSettingsSection?: (section: 'default_cores' | 'bank') => void;
  onOpenAiHub?: (tab: 'voice' | 'bill' | 'chat' | 'label') => void;
  onDirtyChange?: (dirty: boolean) => void;
  onNotify: (msg: string) => void;
}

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

const ALL_SERVICES: ServiceType[] = [
  'thay_loi',
  'sua_chua',
  'lap_dat',
  'tu_van',
  'bao_hanh',
];

const ALL_SOURCES: CustomerSource[] = [
  'quang_cao_zalo',
  'quang_cao_fb',
  'zalo_tu_nhan',
  'fb_tu_nhan',
  'nguoi_gioi_thieu',
  'zalo_chua_ro',
  'fb_chua_ro',
  'khac',
];

export function QuickJobForm({
  prefill,
  onDone,
  onCancel,
  onOpenSettingsSection,
  onOpenAiHub,
  onDirtyChange,
  onNotify,
}: QuickJobFormProps) {
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines =
    useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const allJobs =
    useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const referrers =
    useLiveQuery(() => db.referrers.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockMovements =
    useLiveQuery(() => db.stockMovements.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockAudits =
    useLiveQuery(() => db.stockAudits.filter((x) => !x.deleted).toArray(), []) ?? [];
  const socialGroups =
    useLiveQuery(() => db.socialGroups.filter((x) => !x.deleted).toArray(), []) ?? [];
  const socialPostHistory =
    useLiveQuery(() => db.socialPostHistory.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const latestStockAudit = useMemo(() => getLatestStockAudit(stockAudits), [stockAudits]);

  const avgCostByMaterial = useMemo(
    () =>
      computeInventorySnapshot({
        materials,
        stockMovements,
        stockAudits,
        settings,
        todayISO: todayISO(),
      }).avgCostByMaterial,
    [materials, stockMovements, stockAudits, settings]
  );

  const isEditing = Boolean(prefill?.jobId);
  const [loadedJobId, setLoadedJobId] = useState<string | null>(null);
  const [addingToInquiryBook, setAddingToInquiryBook] = useState(false);
  const lastSavedDoneJobRef = useRef<Job | null>(null);
  const editBaselineRef = useRef<string | null>(null);

  const currentJobIdForInquiry = prefill?.jobId ?? loadedJobId ?? undefined;
  const linkedInquiry = useLiveQuery(async () => {
    if (!currentJobIdForInquiry) return undefined;
    const stableId = getLegacyMigratedInquiryId(currentJobIdForInquiry);
    const byId = await db.inquiries.get(stableId);
    if (byId && !byId.deleted) return byId;
    return db.inquiries
      .filter((i) => !i.deleted && i.sourceJobId === currentJobIdForInquiry)
      .first();
  }, [currentJobIdForInquiry]);

  // Mode chọn căn có sẵn hay tạo căn mới
  const [aptMode, setAptMode] = useState<'existing' | 'new'>(
    !prefill?.jobId &&
      !prefill?.apartmentId &&
      Boolean(prefill?.newProject || prefill?.newUnitCode || prefill?.newCustomerName)
      ? 'new'
      : 'existing'
  );
  const [aptSearch, setAptSearch] = useState('');
  const [selectedAptId, setSelectedAptId] = useState<string>(prefill?.apartmentId ?? '');
  const [selectedMachineId, setSelectedMachineId] = useState<string>(prefill?.machineId ?? '');
  const [selectedContactId, setSelectedContactId] = useState<string>(prefill?.contactId ?? '');

  // Trường tạo căn + khách + máy mới
  const [newProject, setNewProject] = useState(prefill?.newProject || 'Rivana');
  const [newUnitCode, setNewUnitCode] = useState(prefill?.newUnitCode || '');
  const [newDetailAddr, setNewDetailAddr] = useState('');
  const [newCustomerName, setNewCustomerName] = useState(prefill?.newCustomerName || '');
  const [newZaloName, setNewZaloName] = useState(prefill?.newZaloName || '');
  const [newPhone, setNewPhone] = useState(prefill?.newPhone || '');
  const [newRole, setNewRole] = useState<ContactRole>('chua_ro');
  const [newBrand, setNewBrand] = useState('');
  const [newModel, setNewModel] = useState('');
  // Chặng 7B.3 (B2): Xác nhận khi trùng mã căn cùng dự án & chọn vai trò người hỏi giá khi dùng căn có sẵn
  const [dismissedDupUnitAptIds, setDismissedDupUnitAptIds] = useState<string[]>([]);
  const [pendingInquirerForExistingApt, setPendingInquirerForExistingApt] = useState<{
    name: string;
    phone?: string;
    zaloName?: string;
  } | null>(null);
  const [existingAptInquirerRole, setExistingAptInquirerRole] = useState<
    'chu_nha' | 'khach_thue' | 'keep_existing'
  >('khach_thue');

  // Thông tin việc
  const [serviceTypes, setServiceTypes] = useState<ServiceType[]>(
    prefill?.serviceTypes?.length
      ? prefill.serviceTypes
      : prefill?.soldMachineProductId
        ? ['lap_dat']
        : ['thay_loi']
  );
  const [selectedPackageId, setSelectedPackageId] = useState<string>(prefill?.packageId ?? '');
  const [missingDefaultCore, setMissingDefaultCore] = useState<DefaultCoreSlot | null>(null);
  const [soldMachineProductId, setSoldMachineProductId] = useState<string>(
    prefill?.soldMachineProductId ?? ''
  );
  const [prefillProductApplied, setPrefillProductApplied] = useState(false);
  const [items, setItems] = useState<JobItem[]>([]);
  const [coreGroups, setCoreGroups] = useState<CoreGroup[]>(
    prefill?.coreGroups?.length
      ? prefill.coreGroups
      : prefill?.coreGroup
        ? [prefill.coreGroup]
        : []
  );
  const [collectedInput, setCollectedInput] = useState(
    prefill?.collectedAmount ? String(prefill.collectedAmount) : ''
  );
  const [manualCostInput, setManualCostInput] = useState('');
  const [costTouched, setCostTouched] = useState(false);
  const [showCostProfit, setShowCostProfit] = useState<boolean>(() => getSessionShowCostProfit());

  const handleToggleShowCostProfit = () => {
    setShowCostProfit((prev) => toggleSessionShowCostProfit(prev));
  };

  const [source, setSource] = useState<CustomerSource>(prefill?.newSource ?? 'quang_cao_zalo');
  const [sourceGroupId, setSourceGroupId] = useState<string>(prefill?.newSourceGroupId ?? '');
  const [sourceGroupName, setSourceGroupName] = useState<string>(prefill?.newSourceGroupName ?? '');
  const recentPostedGroups14d = useMemo(
    () =>
      getRecentlyPostedGroups({
        history: socialPostHistory,
        groups: socialGroups,
        todayISO: todayISO(),
        withinDays: 14,
      }),
    [socialPostHistory, socialGroups]
  );
  const [referrerId, setReferrerId] = useState<string>(prefill?.newReferrerId ?? '');
  const [commissionInput, setCommissionInput] = useState('');
  const [commissionTouched, setCommissionTouched] = useState(false);
  const [repeatRefDecision, setRepeatRefDecision] = useState<'pending' | 'yes' | 'no'>('pending');
  const [addingRef, setAddingRef] = useState(false);
  const [newRefName, setNewRefName] = useState('');
  const [newRefPhone, setNewRefPhone] = useState('');

  const [status, setStatus] = useState<JobStatus>(prefill?.status ?? 'hen');
  const [contactDate, setContactDate] = useState(todayISO());
  const [scheduledDate, setScheduledDate] = useState(prefill?.scheduledDate ?? todayISO());
  const [scheduledTime, setScheduledTime] = useState(prefill?.scheduledTime ?? '09:00');
  const [durationInput, setDurationInput] = useState('45');
  const [durationTouched, setDurationTouched] = useState(false);
  const [executionDate, setExecutionDate] = useState(todayISO());
  const [notes, setNotes] = useState(prefill?.notes || '');

  // Chặng 6B + 6B.1: Lịch sử thu tiền (nhiều lần), Điểm đo TDS theo từng máy, Chẩn đoán sự cố & Phiếu dịch vụ
  const [paymentEntries, setPaymentEntries] = useState<PaymentEntry[]>([]);
  const [paymentEntriesInitialized, setPaymentEntriesInitialized] = useState(false);
  const [showAddPaymentRow, setShowAddPaymentRow] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [payDraftAmount, setPayDraftAmount] = useState('');
  const [payDraftDate, setPayDraftDate] = useState(todayISO());
  const [payDraftMethod, setPayDraftMethod] = useState<PaymentMethod>('tien_mat');
  const [payDraftNote, setPayDraftNote] = useState('');
  const [tdsFeedInput, setTdsFeedInput] = useState('');
  const [tdsAfterRoInput, setTdsAfterRoInput] = useState('');
  const [tdsAfterFunctionalInput, setTdsAfterFunctionalInput] = useState('');
  const [tdsLegacyUncertainPoint, setTdsLegacyUncertainPoint] = useState(false);
  const [showTdsSlotPicker, setShowTdsSlotPicker] = useState(false);
  const pendingTdsAiSlotRef = useRef<TdsFieldKey>('tdsAfterRo');
  const autoPrefilledDefaultsRef = useRef(false);
  const [tdsAiBusy, setTdsAiBusy] = useState(false);
  const tdsFileRef = useRef<HTMLInputElement>(null);
  const [symptoms, setSymptoms] = useState<string[]>(prefill?.symptoms ?? []);
  const [actualCause, setActualCause] = useState('');
  const [inspectionFindings, setInspectionFindings] = useState<string[]>(() =>
    normalizeInspectionFindings(prefill?.inspectionFindings)
  );
  const [newFindingInput, setNewFindingInput] = useState('');
  const [suggestedMaterialIds, setSuggestedMaterialIds] = useState<string[]>(
    prefill?.suggestedMaterialIds ?? []
  );
  const [warrantyText, setWarrantyText] = useState('');
  const [showQrModal, setShowQrModal] = useState(false);
  const [receiptJob, setReceiptJob] = useState<Job | null>(null);
  const [showTroubleshooter, setShowTroubleshooter] = useState(false);
  const [loadedExistingJob, setLoadedExistingJob] = useState<Job | null>(null);

  // Picker vật tư lẻ
  const [showMatPicker, setShowMatPicker] = useState(false);
  const [matSearch, setMatSearch] = useState('');

  // Modal bổ sung / sửa máy hiện tại hoặc thêm máy mới
  const [machineModal, setMachineModal] = useState<{
    mode: 'edit' | 'add';
    machine?: Machine;
  } | null>(null);

  // Hộp thoại hỏi bổ sung SĐT / Vai trò sau khi chuyển "Đã xong"
  const [postDonePrompt, setPostDonePrompt] = useState<{
    jobId: string;
    contactId: string;
    apartmentId: string;
    machineId?: string;
    contactName: string;
    needPhone: boolean;
    needRole: boolean;
    phoneValue: string;
    roleValue: ContactRole;
  } | null>(null);

  // Màn hình chụp ảnh hiện trạng sau khi chuyển "Đã xong"
  const [postDonePhotoModal, setPostDonePhotoModal] = useState<{
    jobId: string;
    apartmentId: string;
    machineId?: string;
  } | null>(null);

  // Hộp thoại "Thêm vào lịch điện thoại" sau khi lưu việc Hẹn
  const [postScheduledModal, setPostScheduledModal] = useState<{
    job: Job;
    apartment?: Apartment;
    contact?: Contact;
    packageName?: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [showStatusSheet, setShowStatusSheet] = useState(false);
  const [showAllPackages, setShowAllPackages] = useState(false);
  const [showAllServicePackagesFallback, setShowAllServicePackagesFallback] = useState(false);
  const [showScheduleExtras, setShowScheduleExtras] = useState(
    Boolean(
      prefill?.convertInquiryId ||
        (prefill?.collectedAmount && prefill.collectedAmount > 0) ||
        prefill?.newReferrerId ||
        prefill?.newSourceGroupId
    )
  );

  // Nạp dữ liệu nếu đang SỬA 1 việc có sẵn
  useEffect(() => {
    if (!prefill?.jobId || loadedJobId === prefill.jobId) return;
    (async () => {
      const existing = await db.jobs.get(prefill.jobId!);
      if (!existing) return;
      setLoadedJobId(existing.id);
      setAptMode('existing');
      setSelectedAptId(existing.apartmentId);
      setSelectedMachineId(existing.machineId ?? '');
      setSelectedContactId(existing.contactId);
      const baseServices: ServiceType[] = existing.serviceTypes.length
        ? existing.serviceTypes
        : ['thay_loi'];
      const mergedServices: ServiceType[] = prefill.serviceTypes?.length
        ? Array.from(new Set<ServiceType>([...baseServices, ...prefill.serviceTypes]))
        : baseServices;
      setServiceTypes(mergedServices);
      setSelectedPackageId(existing.packageId ?? '');
      setSoldMachineProductId(existing.soldMachineProductId ?? '');
      setItems(existing.items ?? []);
      setCoreGroups(existing.coreGroupsReplaced ?? []);
      setCollectedInput(existing.collectedAmount ? String(existing.collectedAmount) : '');
      setManualCostInput(existing.totalCost ? String(existing.totalCost) : '');
      setCostTouched(true);
      setReferrerId(existing.referrerId ?? '');
      setCommissionInput(existing.commissionAmount ? String(existing.commissionAmount) : '');
      setCommissionTouched(true);
      setRepeatRefDecision(existing.referrerId ? 'yes' : 'no');
      setStatus(existing.status);
      setContactDate(existing.contactDate || todayISO());
      setScheduledDate(existing.scheduledDate || todayISO());
      setScheduledTime(existing.scheduledTime || '09:00');
      setDurationInput(
        String(
          existing.durationMinutes ||
            getDefaultDurationForServices(existing.serviceTypes ?? [], settings)
        )
      );
      setDurationTouched(Boolean(existing.durationMinutes));
      setExecutionDate(existing.executionDate || todayISO());
      setNotes(existing.notes ?? '');
      setLoadedExistingJob(existing);
      setPaymentEntries(
        materializeJobPayments(existing, { deviceId: getLocalDeviceId() })
      );
      setPaymentEntriesInitialized(true);
      const resolvedTds = resolveJobTdsValues(existing);
      setTdsFeedInput(
        typeof resolvedTds.tdsFeed === 'number' ? String(resolvedTds.tdsFeed) : ''
      );
      setTdsAfterRoInput(
        typeof resolvedTds.tdsAfterRo === 'number' ? String(resolvedTds.tdsAfterRo) : ''
      );
      setTdsAfterFunctionalInput(
        typeof resolvedTds.tdsAfterFunctional === 'number'
          ? String(resolvedTds.tdsAfterFunctional)
          : ''
      );
      setTdsLegacyUncertainPoint(Boolean(resolvedTds.tdsLegacyUncertainPoint));
      setSymptoms(
        Array.from(
          new Set([...(existing.symptoms ?? []), ...(prefill.symptoms ?? [])].filter(Boolean))
        )
      );
      setActualCause(existing.actualCause ?? '');
      setInspectionFindings(
        mergeInspectionFindings(existing.inspectionFindings, prefill.inspectionFindings)
      );
      setSuggestedMaterialIds(
        Array.from(
          new Set(
            [...(existing.suggestedMaterialIds ?? []), ...(prefill.suggestedMaterialIds ?? [])].filter(
              Boolean
            )
          )
        )
      );
      setWarrantyText(existing.warrantyText ?? '');

      const ct = await db.contacts.get(existing.contactId);
      if (ct) setSource(ct.source);
    })();
  }, [prefill?.jobId, loadedJobId]);

  function applySoldMachineProduct(prod: MachineProduct) {
    setSoldMachineProductId(prod.id);
    setSelectedPackageId('');
    setServiceTypes((prev) => (prev.includes('lap_dat') ? prev : ['lap_dat']));
    if (prod.sellingPrice > 0) {
      setCollectedInput(String(prod.sellingPrice));
    }

    // Nếu mẫu máy liên kết với 1 vật tư trong Kho -> đưa vào items để Chặng 5 tự trừ/hoàn kho!
    if (prod.linkedMaterialId) {
      const linkedMat = materials.find((m) => m.id === prod.linkedMaterialId);
      const unitCost =
        avgCostByMaterial.get(prod.linkedMaterialId) ||
        linkedMat?.importPrice ||
        prod.dealerPrice ||
        0;
      setItems([
        {
          materialId: prod.linkedMaterialId,
          name: linkedMat?.name || prod.fullName || `${prod.brand} ${prod.model}`,
          group: 'may',
          quantity: 1,
          importPrice: unitCost,
          refPrice: prod.sellingPrice || prod.webPrice || 0,
        },
      ]);
      setCostTouched(false);
    } else {
      setItems([
        {
          name: prod.fullName || `${prod.brand} ${prod.model}`,
          group: 'may',
          quantity: 1,
          importPrice: prod.dealerPrice || 0,
          refPrice: prod.sellingPrice || prod.webPrice || 0,
        },
      ]);
      setManualCostInput(String(prod.dealerPrice || 0));
      setCostTouched(true);
    }

    if (!notes.trim()) {
      setNotes(
        `Bán & lắp máy ${prod.brand} ${prod.model}${prod.warranty ? ` (BH ${prod.warranty})` : ''}`
      );
    }
    if (aptMode === 'new') {
      setNewBrand(prod.brand);
      setNewModel(prod.model);
    }
  }

  // Tự áp dụng mẫu máy khi đi từ nút "Chốt bán" ở màn Danh mục / Tư vấn
  useEffect(() => {
    if (prefill?.jobId || !prefill?.soldMachineProductId || prefillProductApplied) return;
    const prod = machineProducts.find((p) => p.id === prefill.soldMachineProductId);
    if (!prod) return;
    setPrefillProductApplied(true);
    applySoldMachineProduct(prod);
  }, [prefill?.jobId, prefill?.soldMachineProductId, prefillProductApplied, machineProducts]);

  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const referrerById = useMemo(() => new Map(referrers.map((r) => [r.id, r])), [referrers]);

  // Chặng 7B.2 (A7): Theo dõi trạng thái nháp chưa lưu để hỏi xác nhận trước khi bấm "Cập nhật ngay"
  const editSignature = useMemo(
    () =>
      JSON.stringify({
        status,
        scheduledDate,
        scheduledTime,
        executionDate,
        selectedAptId,
        selectedMachineId,
        serviceTypes,
        items,
        collectedInput,
        notes,
        actualCause,
        inspectionFindings,
        tdsFeedInput,
        tdsAfterRoInput,
        tdsAfterFunctionalInput,
        referrerId,
      }),
    [
      status,
      scheduledDate,
      scheduledTime,
      executionDate,
      selectedAptId,
      selectedMachineId,
      serviceTypes,
      items,
      collectedInput,
      notes,
      actualCause,
      inspectionFindings,
      tdsFeedInput,
      tdsAfterRoInput,
      tdsAfterFunctionalInput,
      referrerId,
    ]
  );

  useEffect(() => {
    if (isEditing && loadedJobId && editBaselineRef.current === null) {
      editBaselineRef.current = editSignature;
    }
  }, [isEditing, loadedJobId, editSignature]);

  useEffect(() => {
    const hasModifiedExisting = Boolean(
      isEditing &&
        loadedJobId &&
        editBaselineRef.current !== null &&
        editBaselineRef.current !== editSignature
    );
    const dirty = hasUnsavedQuickJobDraft({
      isEditing,
      aptMode,
      selectedAptId,
      newUnitCode,
      newCustomerName,
      newPhone,
      newDetailAddr,
      itemsCount: items.length,
      collectedInput,
      notes,
      actualCause,
      inspectionFindingsCount: inspectionFindings.length,
      tdsFeedInput,
      tdsAfterRoInput,
      tdsAfterFunctionalInput,
      hasModifiedExisting,
    });
    onDirtyChange?.(dirty);
  }, [
    isEditing,
    loadedJobId,
    editSignature,
    aptMode,
    selectedAptId,
    newUnitCode,
    newCustomerName,
    newPhone,
    newDetailAddr,
    items.length,
    collectedInput,
    notes,
    actualCause,
    inspectionFindings.length,
    tdsFeedInput,
    tdsAfterRoInput,
    tdsAfterFunctionalInput,
    onDirtyChange,
  ]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  // Tự cập nhật thời lượng mặc định theo loại việc khi người dùng chưa sửa tay
  const effectiveDurationMinutes = useMemo(() => {
    if (durationTouched) {
      return Math.max(10, Number(durationInput.replace(/[^\d]/g, '')) || 45);
    }
    return getDefaultDurationForServices(serviceTypes, settings);
  }, [durationTouched, durationInput, serviceTypes, settings]);

  // Căn hộ đang chọn (hoặc căn hộ tạm khi tạo mới) để tính trùng lịch & gộp tuyến
  const candidateApartmentForSchedule = useMemo(() => {
    if (aptMode === 'existing') return selectedAptId ? aptById.get(selectedAptId) : undefined;
    if (!newProject.trim() && !newUnitCode.trim() && !newDetailAddr.trim()) return undefined;
    return {
      id: '__new__',
      project: newProject.trim() || 'Nhà riêng',
      unitCode: newUnitCode.trim(),
      normalizedUnitCode: normalizeUnitCode(newUnitCode.trim()),
      detailAddress: newDetailAddr.trim() || newUnitCode.trim(),
    };
  }, [aptMode, selectedAptId, aptById, newProject, newUnitCode, newDetailAddr]);

  const scheduleConflicts = useMemo(() => {
    if (status !== 'hen' || !scheduledDate || !scheduledTime) return [];
    return checkScheduleConflicts({
      date: scheduledDate,
      startTime: scheduledTime,
      durationMinutes: effectiveDurationMinutes,
      apartment: candidateApartmentForSchedule,
      existingJobs: allJobs,
      apartmentsById: aptById,
      contactsById: contactById,
      settings,
      excludeJobId: prefill?.jobId,
    });
  }, [
    status,
    scheduledDate,
    scheduledTime,
    effectiveDurationMinutes,
    candidateApartmentForSchedule,
    allJobs,
    aptById,
    contactById,
    settings,
    prefill?.jobId,
  ]);

  const slotSuggestions = useMemo(() => {
    if (status !== 'hen' || !scheduledDate) return [];
    return suggestAvailableSlots({
      date: scheduledDate,
      preferredTime: scheduledTime,
      durationMinutes: effectiveDurationMinutes,
      apartment: candidateApartmentForSchedule,
      existingJobs: allJobs,
      apartmentsById: aptById,
      contactsById: contactById,
      settings,
      excludeJobId: prefill?.jobId,
      maxSuggestions: 3,
    });
  }, [
    status,
    scheduledDate,
    scheduledTime,
    effectiveDurationMinutes,
    candidateApartmentForSchedule,
    allJobs,
    aptById,
    contactById,
    settings,
    prefill?.jobId,
  ]);
  const selectedApt = useMemo(
    () => apartments.find((a) => a.id === selectedAptId),
    [apartments, selectedAptId]
  );
  const aptMachines = useMemo(
    () => machines.filter((m) => m.apartmentId === selectedAptId),
    [machines, selectedAptId]
  );

  // Tự động điền sẵn vật tư mặc định cho việc MỚI khi được truyền sẵn coreGroups (Chặng 6B.2 mục 5)
  // KHÔNG bao giờ sửa vật tư của các việc cũ đã lưu!
  useEffect(() => {
    if (
      isEditing ||
      prefill?.jobId ||
      autoPrefilledDefaultsRef.current ||
      materials.length === 0 ||
      items.length > 0 ||
      selectedPackageId ||
      soldMachineProductId
    ) {
      return;
    }
    const targetGroups = coreGroups.filter(
      (cg): cg is 'loi_tho' | 'loi_ro' => cg === 'loi_tho' || cg === 'loi_ro'
    );
    if (targetGroups.length === 0) return;
    autoPrefilledDefaultsRef.current = true;
    const defaults: JobItem[] = [];
    for (const cg of targetGroups) {
      const built = buildDefaultJobItemForCoreGroup({
        coreGroup: cg,
        materials,
        avgCostByMaterial,
        settings,
      });
      if (built) defaults.push(built);
    }
    if (defaults.length > 0) {
      setItems(defaults);
      setCostTouched(false);
    }
  }, [
    isEditing,
    prefill?.jobId,
    materials,
    items.length,
    selectedPackageId,
    soldMachineProductId,
    coreGroups,
    avgCostByMaterial,
    settings,
  ]);

  // Tự động chọn máy & khách mặc định khi chọn căn hộ có sẵn
  useEffect(() => {
    if (aptMode !== 'existing' || !selectedApt) return;
    if (!selectedMachineId || !aptMachines.some((m) => m.id === selectedMachineId)) {
      setSelectedMachineId(aptMachines[0]?.id ?? '');
    }
    if (!selectedContactId) {
      const cid =
        selectedApt.currentTenantContactId ||
        selectedApt.ownerContactId ||
        selectedApt.occupancyHistory?.[selectedApt.occupancyHistory.length - 1]?.contactId ||
        '';
      if (cid) {
        setSelectedContactId(cid);
        const ct = contactById.get(cid);
        if (ct) setSource(ct.source);
      }
    }
  }, [aptMode, selectedApt, aptMachines, selectedMachineId, selectedContactId, contactById]);

  const activeContact = selectedContactId ? contactById.get(selectedContactId) : undefined;

  // Vai trò hiện hành để gợi ý gói thông minh
  const effectiveRole: ContactRole = useMemo(() => {
    if (aptMode === 'new') return newRole;
    if (selectedApt?.currentTenantContactId && selectedContactId === selectedApt.currentTenantContactId) {
      return 'khach_thue';
    }
    if (selectedApt?.ownerContactId && selectedContactId === selectedApt.ownerContactId) {
      return 'chu_nha';
    }
    if (activeContact?.role) return activeContact.role;
    if (selectedApt?.currentTenantContactId) return 'khach_thue';
    if (selectedApt?.ownerContactId) return 'chu_nha';
    return 'chua_ro';
  }, [aptMode, newRole, selectedApt, selectedContactId, activeContact]);

  // Người giới thiệu vĩnh viễn đã lưu trên hồ sơ khách / căn (dùng để HỎI lại khi khách quay lại!)
  const permanentReferrerId = useMemo(() => {
    if (aptMode === 'new' || isEditing) return undefined;
    return activeContact?.referrerId || selectedApt?.defaultReferrerId;
  }, [aptMode, isEditing, activeContact, selectedApt]);

  const permanentReferrer = permanentReferrerId ? referrerById.get(permanentReferrerId) : undefined;

  // Lọc gói mẫu theo loại dịch vụ đang chọn & sắp xếp gợi ý theo Chủ nhà / Khách thuê (Chặng 7C-2)
  const sortedPackages = useMemo(() => {
    if (showAllServicePackagesFallback) {
      const activePkgs = packages.filter((p) => p.active);
      return [...activePkgs].sort((a, b) => (a.isFullSet ? 1 : 0) - (b.isFullSet ? 1 : 0));
    }
    return filterPackagesForServices({
      packages,
      serviceTypes,
      effectiveRole,
    });
  }, [packages, serviceTypes, effectiveRole, showAllServicePackagesFallback]);

  // Tìm căn hộ theo mã căn (có chuẩn hóa!), dự án, tên khách, SĐT; khi trống chỉ hiện tối đa 3 căn gần đây
  const filteredApartments = useMemo(() => {
    const rawQ = aptSearch.trim().toLowerCase();
    if (!rawQ) {
      return selectRecentApartmentsForPicker({
        apartments,
        jobs: allJobs,
        limit: 3,
      });
    }
    const normQ = normalizeUnitCode(aptSearch).toLowerCase();
    const compactQ = rawQ.replace(/[\s.,-]+/g, '');
    return apartments
      .filter((a) => {
        const ctId =
          a.currentTenantContactId ||
          a.ownerContactId ||
          a.occupancyHistory?.[a.occupancyHistory.length - 1]?.contactId;
        const ct = ctId ? contactById.get(ctId) : undefined;
        const unitCompact = (a.normalizedUnitCode || a.unitCode || '')
          .toLowerCase()
          .replace(/[\s.,-]+/g, '');
        return (
          (normQ && a.normalizedUnitCode.toLowerCase().includes(normQ)) ||
          unitCompact.includes(compactQ) ||
          a.project.toLowerCase().includes(rawQ) ||
          a.detailAddress.toLowerCase().includes(rawQ) ||
          (ct?.name.toLowerCase().includes(rawQ) ?? false) ||
          (ct?.zaloName?.toLowerCase().includes(rawQ) ?? false) ||
          (ct?.phone?.includes(compactQ) ?? false)
        );
      })
      .slice(0, 15);
  }, [apartments, allJobs, aptSearch, contactById]);

  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    return materials.filter((m) => {
      if (!m.active) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        MATERIAL_GROUP_LABELS[m.group].toLowerCase().includes(q)
      );
    });
  }, [materials, matSearch]);

  // Tính tiền tự động
  const itemsCostSum = useMemo(
    () => items.reduce((s, it) => s + it.importPrice * it.quantity, 0),
    [items]
  );
  const itemsRefSum = useMemo(
    () => items.reduce((s, it) => s + it.refPrice * it.quantity, 0),
    [items]
  );

  const collectedNum = Number(collectedInput.replace(/[^\d]/g, '')) || 0;
  const effectiveCost = costTouched
    ? Number(manualCostInput.replace(/[^\d]/g, '')) || 0
    : itemsCostSum;

  // Tính hoa hồng tự động khi chọn người giới thiệu (trừ khi đã sửa tay)
  function computeDefaultCommission(refId: string, collected: number): number {
    if (!refId) return 0;
    const ref = referrerById.get(refId);
    if (ref && ref.customCommissionType === 'fixed') {
      return ref.customCommissionValue ?? settings.commissionFixedDefault;
    }
    if (ref && ref.customCommissionType === 'percent') {
      const pct = ref.customCommissionValue ?? settings.commissionPercentDefault;
      return Math.round((collected * pct) / 100);
    }
    if (settings.commissionMode === 'percent') {
      return Math.round((collected * settings.commissionPercentDefault) / 100);
    }
    return settings.commissionFixedDefault;
  }

  const effectiveCommission = useMemo(() => {
    if (!referrerId) return 0;
    if (commissionTouched) return Number(commissionInput.replace(/[^\d]/g, '')) || 0;
    return computeDefaultCommission(referrerId, collectedNum);
  }, [referrerId, commissionTouched, commissionInput, collectedNum, referrerById, settings]);

  const profit = collectedNum - effectiveCost - effectiveCommission;

  function toggleService(sv: ServiceType) {
    setServiceTypes((prev) =>
      prev.includes(sv) ? (prev.length > 1 ? prev.filter((x) => x !== sv) : prev) : [...prev, sv]
    );
  }

  function toggleCoreGroup(cg: CoreGroup) {
    const turningOn = !coreGroups.includes(cg);
    setCoreGroups((prev) => (prev.includes(cg) ? prev.filter((x) => x !== cg) : [...prev, cg]));

    // Chặng 6B.2 + 6D.1: Khi chọn Thay 3 lõi thô / Thay lõi RO -> điền sẵn vật tư mặc định từ defaultCoreMaterials
    if (turningOn && !isEditing && (cg === 'loi_tho' || cg === 'loi_ro')) {
      const alreadyHasGroup = items.some((it) => it.group === cg);
      if (!alreadyHasGroup) {
        const built = buildDefaultJobItemForCoreGroup({
          coreGroup: cg,
          materials,
          avgCostByMaterial,
          settings,
        });
        if (built) {
          setMissingDefaultCore(null);
          setCostTouched(false);
          setItems((prevItems) =>
            prevItems.some((it) => it.group === cg) ? prevItems : [...prevItems, built]
          );
        } else {
          setMissingDefaultCore(cg);
        }
      }
    } else if (!turningOn && missingDefaultCore === cg) {
      setMissingDefaultCore(null);
    }
  }

  function applyPackage(pkg: ServicePackage) {
    setSelectedPackageId(pkg.id);
    setCollectedInput(String(pkg.price));

    const built = buildJobItemsForPackage({
      pkg,
      materials,
      avgCostByMaterial,
      settings,
    });

    if (built.items.length > 0) {
      setItems(built.items);
      setCostTouched(false);
      setMissingDefaultCore(null);
    } else if (built.missingDefaultCore) {
      setMissingDefaultCore(built.missingDefaultCore);
    }

    const nextCores = new Set<CoreGroup>(coreGroups);
    for (const cg of built.coreGroups) nextCores.add(cg);
    setCoreGroups(Array.from(nextCores));

    if (pkg.id === 'pkg_cong_lap_dat') {
      setServiceTypes(['lap_dat']);
    } else if (!serviceTypes.includes('thay_loi')) {
      setServiceTypes((prev) => [...prev, 'thay_loi']);
    }
  }

  function addMaterialItem(m: Material) {
    const effectiveImport = avgCostByMaterial.get(m.id) || m.importPrice;
    setItems((prev) => {
      const idx = prev.findIndex((x) => x.materialId === m.id);
      if (idx >= 0) {
        const clone = [...prev];
        clone[idx] = { ...clone[idx], quantity: clone[idx].quantity + 1 };
        return clone;
      }
      return [
        ...prev,
        {
          materialId: m.id,
          name: m.name,
          group: m.group,
          quantity: 1,
          importPrice: effectiveImport,
          refPrice: m.refPrice,
          missingImportPrice: effectiveImport <= 0 && m.missingImportPrice,
        },
      ];
    });
    setCostTouched(false);
    if (m.group === 'loi_tho' || m.group === 'loi_ro' || m.group === 'cum_chuc_nang') {
      setCoreGroups((prev) => (prev.includes(m.group as CoreGroup) ? prev : [...prev, m.group as CoreGroup]));
    }
  }

  function updateItemQty(idx: number, delta: number) {
    setItems((prev) => {
      const next = [...prev];
      const q = next[idx].quantity + delta;
      if (q <= 0) {
        next.splice(idx, 1);
      } else {
        next[idx] = { ...next[idx], quantity: q };
      }
      return next;
    });
    setCostTouched(false);
  }

  async function handleQuickAddReferrer() {
    if (!newRefName.trim()) return;
    const ref: Referrer = {
      id: newUUID(),
      name: newRefName.trim(),
      phone: newRefPhone.replace(/\D/g, '') || undefined,
      customCommissionType: 'default',
      createdAt: new Date().toISOString(),
    };
    await db.referrers.put(ref);
    setReferrerId(ref.id);
    setCommissionTouched(false);
    setAddingRef(false);
    setNewRefName('');
    setNewRefPhone('');
    onNotify(`Đã thêm người giới thiệu "${ref.name}".`);
  }

  async function handleSaveJob() {
    if (saving) return;

    // Kiểm tra tối thiểu căn hộ / khách hàng
    if (aptMode === 'existing' && !selectedAptId) {
      onNotify('Hãy chọn 1 căn hộ hoặc chuyển sang "Tạo căn mới".');
      return;
    }
    if (aptMode === 'new' && !newCustomerName.trim() && !newUnitCode.trim() && !newDetailAddr.trim()) {
      onNotify('Hãy nhập ít nhất tên khách hoặc mã căn / địa chỉ.');
      return;
    }
    if (aptMode === 'new' && duplicateUnitCandidate) {
      onNotify(
        `Căn ${duplicateUnitCandidate.normalizedUnitCode || duplicateUnitCandidate.unitCode} đã có trong sổ — hãy chọn [Dùng căn này] hoặc [Tạo căn mới].`
      );
      return;
    }

    setSaving(true);
    try {
      const nowISO = new Date().toISOString();
      const jobId = prefill?.jobId ?? newUUID();
      const existingJob = prefill?.jobId ? await db.jobs.get(prefill.jobId) : undefined;
      const soldProduct = soldMachineProductId
        ? machineProducts.find((p) => p.id === soldMachineProductId)
        : undefined;

      const parsedTdsFeed =
        tdsFeedInput.trim() !== '' && Number.isFinite(Number(tdsFeedInput))
          ? Math.max(0, Math.round(Number(tdsFeedInput)))
          : undefined;
      const parsedTdsAfterRo =
        tdsAfterRoInput.trim() !== '' && Number.isFinite(Number(tdsAfterRoInput))
          ? Math.max(0, Math.round(Number(tdsAfterRoInput)))
          : undefined;
      const parsedTdsAfterFunctional =
        tdsAfterFunctionalInput.trim() !== '' && Number.isFinite(Number(tdsAfterFunctionalInput))
          ? Math.max(0, Math.round(Number(tdsAfterFunctionalInput)))
          : undefined;

      const aptLabelForStock =
        (aptMode === 'existing'
          ? selectedApt?.normalizedUnitCode || selectedApt?.unitCode || selectedApt?.project
          : newUnitCode.trim() || newProject.trim()) || '';

      const attachNewContactToExistingApt =
        aptMode === 'existing' &&
        pendingInquirerForExistingApt &&
        existingAptInquirerRole !== 'keep_existing'
          ? {
              name: pendingInquirerForExistingApt.name,
              phone: pendingInquirerForExistingApt.phone,
              zaloName: pendingInquirerForExistingApt.zaloName,
              role: existingAptInquirerRole,
              source,
              sourceGroupId: sourceGroupId || undefined,
              sourceGroupName: sourceGroupName || undefined,
              referrerId: referrerId || undefined,
            }
          : undefined;

      // Chặng 7B.2 (A5): Toàn bộ ghi việc/căn/máy/khách hỏi giá/nhãn/Sổ sự cố/kho/đợt nhắc chạy trong 1 db.transaction duy nhất
      const saved = await saveQuickJobAtomically({
        aptMode,
        attachNewContactToExistingApt,
        newApartment:
          aptMode === 'new'
            ? {
                project: newProject,
                unitCode: newUnitCode,
                detailAddress: newDetailAddr,
                customerName: newCustomerName,
                zaloName: newZaloName,
                phone: newPhone,
                role: newRole,
                source,
                sourceGroupId: sourceGroupId || undefined,
                sourceGroupName: sourceGroupName || undefined,
                referrerId: referrerId || undefined,
                brand: newBrand,
                model: newModel,
              }
            : undefined,
        recordParams: {
          existingJob,
          jobId,
          contactDate,
          scheduledDate,
          scheduledTime,
          effectiveDurationMinutes,
          executionDate,
          apartmentId: selectedAptId,
          machineId: selectedMachineId,
          contactId: selectedContactId,
          serviceTypes,
          items,
          selectedPackageId,
          soldMachineProductId,
          sourceGroupId,
          sourceGroupName,
          costTouched,
          totalCost: effectiveCost,
          itemsRefSum,
          collectedNum,
          paymentEntries,
          tdsFeed: parsedTdsFeed,
          tdsAfterRo: parsedTdsAfterRo,
          tdsAfterFunctional: parsedTdsAfterFunctional,
          tdsLegacyUncertainPoint,
          symptoms,
          actualCause,
          inspectionFindings,
          suggestedMaterialIds,
          warrantyText,
          referrerId,
          effectiveCommission,
          profit,
          status,
          coreGroups,
          notes,
          nowISO,
        },
        soldProduct,
        convertInquiryId: prefill?.convertInquiryId,
        jobLabelForStock: aptLabelForStock,
      });

      const {
        jobRecord,
        apartmentId: aptId,
        machineId,
        contactId,
        finalContactName,
        finalContactPhone,
        finalRole,
      } = saved;
      setLoadedExistingJob(jobRecord);
      editBaselineRef.current = editSignature;
      onDirtyChange?.(false);

      // Luồng sau khi lưu (nằm ngoài transaction):
      // 1) Trạng thái "Hẹn" -> hiện hộp thoại "Thêm vào lịch điện thoại"
      if (status === 'hen') {
        const [savedApt, savedCt] = await Promise.all([
          db.apartments.get(aptId),
          contactId ? db.contacts.get(contactId) : Promise.resolve(undefined),
        ]);
        const pkgName = selectedPackageId
          ? packages.find((p) => p.id === selectedPackageId)?.name
          : undefined;
        setPostScheduledModal({
          job: jobRecord,
          apartment: savedApt,
          contact: savedCt,
          packageName: pkgName,
        });
        onNotify(isEditing ? 'Đã cập nhật lịch hẹn!' : 'Đã lưu lịch hẹn mới!');
        return;
      }

      // 2) Trạng thái "Đã xong" -> lưu lại bản ghi để hiện thanh nhanh "Đã lưu – Mở căn / Gửi phiếu"
      if (status === 'da_xong') {
        lastSavedDoneJobRef.current = jobRecord;
      } else {
        lastSavedDoneJobRef.current = null;
      }
      const transitionedToDone =
        status === 'da_xong' && (!existingJob || existingJob.status !== 'da_xong');
      const needPhone = status === 'da_xong' && !finalContactPhone;
      const needRole = status === 'da_xong' && finalRole === 'chua_ro';

      if ((needPhone || needRole) && contactId) {
        setPostDonePrompt({
          jobId,
          contactId,
          apartmentId: aptId,
          machineId,
          contactName: finalContactName || 'Khách hàng',
          needPhone,
          needRole,
          phoneValue: '',
          roleValue: 'chua_ro',
        });
        onNotify('Đã lưu việc "Đã xong"!');
      } else if (transitionedToDone) {
        setPostDonePhotoModal({ jobId, apartmentId: aptId, machineId });
        onNotify('Đã lưu việc "Đã xong"! Bạn có thể chụp ảnh hiện trạng hoặc bỏ qua.');
      } else {
        onNotify(isEditing ? 'Đã cập nhật công việc!' : 'Đã lưu công việc mới!');
        onDone(
          lastSavedDoneJobRef.current ? { savedDoneJob: lastSavedDoneJobRef.current } : undefined
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePostDone() {
    if (!postDonePrompt) return;
    const nowISO = new Date().toISOString();
    const cleanPhone = normalizePhoneVN(postDonePrompt.phoneValue);
    const updates: Partial<Contact> = { updatedAt: nowISO };
    if (cleanPhone.length >= 9) updates.phone = cleanPhone;
    if (postDonePrompt.roleValue !== 'chua_ro') updates.role = postDonePrompt.roleValue;

    await db.transaction('rw', [db.contacts, db.apartments], async () => {
      await db.contacts.update(postDonePrompt.contactId, updates);

      if (postDonePrompt.roleValue === 'chu_nha') {
        await db.apartments.update(postDonePrompt.apartmentId, {
          ownerContactId: postDonePrompt.contactId,
          updatedAt: nowISO,
        });
      } else if (postDonePrompt.roleValue === 'khach_thue') {
        await db.apartments.update(postDonePrompt.apartmentId, {
          currentTenantContactId: postDonePrompt.contactId,
          updatedAt: nowISO,
        });
      }
    });

    const nextPhotoPrompt = {
      jobId: postDonePrompt.jobId,
      apartmentId: postDonePrompt.apartmentId,
      machineId: postDonePrompt.machineId,
    };
    setPostDonePrompt(null);
    onNotify('Đã bổ sung thông tin khách hàng!');
    setPostDonePhotoModal(nextPhotoPrompt);
  }

  function handleAddCurrentToCalendar() {
    const pkgName = selectedPackageId
      ? packages.find((p) => p.id === selectedPackageId)?.name
      : undefined;
    const tempJob: Job = {
      id: prefill?.jobId || 'temp',
      apartmentId: selectedAptId || '',
      contactId: selectedContactId || '',
      serviceTypes,
      items,
      totalCost: effectiveCost,
      totalRefPrice: itemsRefSum,
      collectedAmount: collectedNum,
      commissionAmount: effectiveCommission,
      profit,
      status: 'hen',
      coreGroupsReplaced: coreGroups,
      scheduledDate,
      scheduledTime,
      durationMinutes: effectiveDurationMinutes,
      notes: notes.trim() || undefined,
      createdAt: '',
      updatedAt: '',
    };
    const ev = buildCalendarEventFromJob({
      job: tempJob,
      apartment: selectedApt,
      contact: activeContact,
      packageName: pkgName,
      settings,
    });
    launchAddToCalendar(ev);
    onNotify('Đang mở Google Calendar để lưu lịch hẹn...');
  }

  const normalizedPreview = newUnitCode.trim() ? normalizeUnitCode(newUnitCode) : '';

  // Chặng 7B.3 (B2): Phát hiện căn trùng mã + tương thích dự án khi tạo căn mới / chốt khách hỏi giá
  const duplicateUnitCandidate = useMemo(() => {
    if (aptMode !== 'new' || isEditing) return undefined;
    const matched = findMatchingApartmentByUnitAndProject({
      unitCode: newUnitCode,
      project: newProject,
      apartments,
    });
    if (!matched || dismissedDupUnitAptIds.includes(matched.id)) return undefined;
    return matched;
  }, [aptMode, isEditing, newUnitCode, newProject, apartments, dismissedDupUnitAptIds]);
  const isScheduleMode = status === 'hen';
  const isSecondaryStatus = SECONDARY_JOB_STATUSES.includes(status);
  const visiblePackages = showAllPackages ? sortedPackages : sortedPackages.slice(0, 6);

  const renderServicesAndPackagesCard = (title: string) => (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
      <h2 className="text-base font-extrabold text-slate-900">{title}</h2>

      {/* Loại dịch vụ (chọn nhiều) */}
      <div className="flex flex-wrap gap-1.5">
        {ALL_SERVICES.map((sv) => {
          const active = serviceTypes.includes(sv);
          return (
            <button
              key={sv}
              type="button"
              onClick={() => {
                toggleService(sv);
                setShowAllServicePackagesFallback(false);
              }}
              className={`min-h-11 whitespace-nowrap rounded-xl px-3 text-xs font-bold ${
                active
                  ? 'bg-sky-600 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              {SERVICE_LABELS[sv]}
            </button>
          );
        })}
      </div>

      {/* Chọn Mẫu máy bán (hiện khi chọn Lắp đặt hoặc đang chốt bán máy mới) */}
      {(serviceTypes.includes('lap_dat') || Boolean(soldMachineProductId)) &&
        machineProducts.length > 0 && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-emerald-950">
                Bán / Lắp máy mới từ Danh mục
              </span>
              {soldMachineProductId && (
                <button
                  type="button"
                  onClick={() => setSoldMachineProductId('')}
                  className="text-xs font-bold text-slate-500 underline"
                >
                  Bỏ chọn
                </button>
              )}
            </div>
            <select
              value={soldMachineProductId}
              onChange={(e) => {
                const id = e.target.value;
                setSoldMachineProductId(id);
                const prod = machineProducts.find((p) => p.id === id);
                if (prod) applySoldMachineProduct(prod);
              }}
              className="h-11 w-full rounded-xl border border-emerald-300 bg-white px-2.5 text-sm font-bold text-slate-900"
            >
              <option value="">-- Không chọn (chỉ làm công lắp đặt) --</option>
              {machineProducts
                .filter((p) => p.status === 'dang_ban' || p.id === soldMachineProductId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.brand} {p.model} — Bán {formatMoney(p.sellingPrice)}
                    {showCostProfit ? ` (Vốn ${formatMoney(p.dealerPrice)})` : ''}
                  </option>
                ))}
            </select>
            {soldMachineProductId && (
              <p className="text-xs font-semibold text-emerald-900">
                Khi chuyển việc sang <strong>Đã xong</strong>, app sẽ tự gắn máy này vào căn hộ với ngày lắp = ngày thi công (và tự trừ kho nếu có liên kết Kho).
              </p>
            )}
          </div>
        )}

      {/* Gói mẫu: lưới 2 cột, tên ngắn + giá, lọc theo loại dịch vụ đã chọn, "Xem thêm" nếu > 6 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-bold text-slate-600">
            Gói mẫu{' '}
            {effectiveRole !== 'chua_ro' && (
              <span className="text-sky-700">(gợi ý {ROLE_LABELS[effectiveRole]})</span>
            )}
          </span>
          {sortedPackages.length === 0 && !showAllServicePackagesFallback && packages.some((p) => p.active) && (
            <button
              type="button"
              onClick={() => setShowAllServicePackagesFallback(true)}
              className="font-bold text-sky-700 underline"
            >
              Hiện tất cả gói
            </button>
          )}
        </div>

        {visiblePackages.length > 0 ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              {visiblePackages.map((pkg) => {
                const selected = selectedPackageId === pkg.id;
                const isHighlighted =
                  (effectiveRole === 'chu_nha' && pkg.isFullSet) ||
                  (effectiveRole === 'khach_thue' &&
                    !pkg.isFullSet &&
                    pkg.targetRole === 'khach_thue');
                return (
                  <button
                    key={pkg.id}
                    type="button"
                    onClick={() => applyPackage(pkg)}
                    className={`flex min-h-[68px] flex-col justify-between rounded-2xl border p-2.5 text-left transition-all ${
                      selected
                        ? 'border-sky-600 bg-sky-50 ring-1 ring-sky-200'
                        : isHighlighted
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="line-clamp-2 text-xs font-bold leading-snug text-slate-900">
                      {pkg.name}
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-1">
                      <span className="text-sm font-extrabold text-sky-700">
                        {formatMoney(pkg.price)}
                      </span>
                      {isHighlighted && (
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
            {sortedPackages.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllPackages((v) => !v)}
                className="flex min-h-11 w-full items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 active:bg-slate-100"
              >
                {showAllPackages ? 'Thu gọn gói' : `Xem thêm (${sortedPackages.length - 6} gói)`}
              </button>
            )}
          </>
        ) : (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
            Không có gói mẫu riêng cho loại dịch vụ này — có thể chọn vật tư lẻ bên dưới.
          </p>
        )}
      </div>

      {/* Nhóm lõi thay (dùng tính hạn nhắc lần sau) */}
      {(serviceTypes.includes('thay_loi') || coreGroups.length > 0) && (
        <div className="border-t border-slate-100 pt-2.5">
          <div className="mb-1.5 text-xs font-semibold text-slate-500">
            Nhóm lõi thay (tính hạn nhắc lần sau):
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(['loi_tho', 'cum_chuc_nang', 'loi_ro'] as CoreGroup[]).map((cg) => {
              const active = coreGroups.includes(cg);
              return (
                <button
                  key={cg}
                  type="button"
                  onClick={() => toggleCoreGroup(cg)}
                  className={`min-h-11 whitespace-nowrap rounded-xl px-1.5 text-xs font-bold ${
                    active
                      ? 'bg-emerald-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-600'
                  }`}
                >
                  {CORE_GROUP_LABELS[cg]}
                </button>
              );
            })}
          </div>
          {missingDefaultCore && (
            <button
              type="button"
              onClick={() => {
                if (onOpenSettingsSection) {
                  onOpenSettingsSection('default_cores');
                } else {
                  onNotify('Vào tab Thêm → Cài đặt → Vật tư mặc định khi thay lõi để chọn.');
                }
              }}
              className="mt-2 flex min-h-11 w-full items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs font-bold text-amber-900 active:bg-amber-100"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              Chưa cài vật tư mặc định ({CORE_GROUP_LABELS[missingDefaultCore]}) – chạm để chọn
            </button>
          )}
        </div>
      )}

      {/* Chẩn đoán sự cố & Nguyên nhân thực tế (khi Sửa chữa / Bảo hành) */}
      {(serviceTypes.includes('sua_chua') || serviceTypes.includes('bao_hanh')) && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-extrabold text-amber-900">
              <Wrench className="h-4 w-4 text-amber-600" />
              Sự cố &amp; Nguyên nhân
            </span>
            <button
              type="button"
              onClick={() => setShowTroubleshooter(true)}
              className="flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl bg-amber-500 px-3 text-xs font-extrabold text-white active:bg-amber-600"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Chẩn đoán AI
            </button>
          </div>
          {suggestedMaterialIds.length > 0 && (
            <p className="text-xs font-semibold text-amber-800">
              Đồ gợi ý cần mang ({suggestedMaterialIds.length} món — đã đưa vào Đồ cần mang hôm nay).
            </p>
          )}
          {!isScheduleMode && (
            <div>
              <label className="mb-1 block text-xs font-bold text-amber-900">
                Nguyên nhân thực tế (lưu vào Sổ tay sự cố)
              </label>
              <input
                type="text"
                value={actualCause}
                onChange={(e) => setActualCause(e.target.value)}
                placeholder="VD: Hỏng van áp cao / nghẹt van flow / thủng màng RO..."
                className="h-11 w-full rounded-xl border border-amber-300 bg-white px-3 text-sm font-semibold"
              />
            </div>
          )}
        </div>
      )}

      {/* Khối Kết quả kiểm tra gửi khách (Chặng 6F — giữ nguyên khi đổi Hẹn lịch <-> Làm xong) */}
      {(inspectionFindings.length > 0 ||
        serviceTypes.includes('sua_chua') ||
        serviceTypes.includes('bao_hanh')) && (
        <div className="rounded-2xl border border-sky-200 bg-sky-50/60 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-xs font-extrabold text-sky-950">
                Kết quả kiểm tra ({inspectionFindings.length})
              </span>
              <p className="text-[11px] text-sky-800/80">
                In gọn trên Phiếu dịch vụ gửi khách — không kèm gợi ý AI hay giá vốn.
              </p>
            </div>
          </div>

          {inspectionFindings.length > 0 && (
            <div className="space-y-1.5">
              {inspectionFindings.map((line, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={line}
                    onChange={(e) => {
                      const val = e.target.value;
                      setInspectionFindings((prev) =>
                        prev.map((item, i) => (i === idx ? val : item))
                      );
                    }}
                    aria-label={`Kết quả kiểm tra dòng ${idx + 1}`}
                    className="h-11 min-w-0 flex-1 rounded-xl border border-sky-200 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setInspectionFindings((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label="Xóa dòng kết quả kiểm tra"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-white text-rose-600 active:bg-rose-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newFindingInput}
              onChange={(e) => setNewFindingInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const clean = sanitizeInspectionFindingLine(newFindingInput);
                  if (!clean) return;
                  setInspectionFindings((prev) => mergeInspectionFindings(prev, [clean]));
                  setNewFindingInput('');
                }
              }}
              placeholder="Thêm 1 dòng kết quả kiểm tra..."
              className="h-11 min-w-0 flex-1 rounded-xl border border-sky-200 bg-white px-3 text-sm text-slate-900"
            />
            <button
              type="button"
              onClick={() => {
                const clean = sanitizeInspectionFindingLine(newFindingInput);
                if (!clean) return;
                setInspectionFindings((prev) => mergeInspectionFindings(prev, [clean]));
                setNewFindingInput('');
              }}
              className="flex h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
            >
              <Plus className="h-4 w-4 shrink-0" />
              Thêm dòng
            </button>
          </div>
        </div>
      )}
    </section>
  );

  const renderMoneySourceReferrerInner = () => (
    <div className="space-y-3">
      <div className={`grid gap-2.5 ${showCostProfit ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600">
            {isScheduleMode ? 'Giá dự kiến (đ)' : 'Giá thu khách (đ)'}
          </label>
          <input
            type="number"
            inputMode="numeric"
            value={collectedInput}
            onChange={(e) => setCollectedInput(e.target.value)}
            placeholder="300000"
            className="h-12 w-full rounded-xl border border-slate-300 px-3 text-base font-extrabold text-sky-800"
          />
        </div>
        {showCostProfit && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Tổng vốn nhập (đ)
            </label>
            <input
              type="number"
              inputMode="numeric"
              value={costTouched ? manualCostInput : itemsCostSum ? String(itemsCostSum) : ''}
              onChange={(e) => {
                setCostTouched(true);
                setManualCostInput(e.target.value);
              }}
              placeholder="0"
              className="h-12 w-full rounded-xl border border-slate-300 px-3 text-base font-bold text-slate-800"
            />
          </div>
        )}
      </div>

      {/* Hỏi lại khi khách quay lại từng có người giới thiệu */}
      {permanentReferrer && repeatRefDecision === 'pending' && (
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-3.5 space-y-2.5">
          <div className="text-sm font-bold text-amber-950">
            Khách này trước do <strong>{permanentReferrer.name}</strong> giới thiệu — Có tính hoa hồng lần này không?
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setRepeatRefDecision('yes');
                setReferrerId(permanentReferrer.id);
                setCommissionTouched(false);
              }}
              className="h-11 rounded-xl bg-amber-600 text-xs font-extrabold text-white"
            >
              Có, tính hoa hồng
            </button>
            <button
              type="button"
              onClick={() => {
                setRepeatRefDecision('no');
                setReferrerId('');
                setCommissionInput('0');
              }}
              className="h-11 rounded-xl border border-amber-300 bg-white text-xs font-bold text-amber-950"
            >
              Không tính lần này
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600">Nguồn khách</label>
          <select
            value={source}
            onChange={(e) => setSource(e.target.value as CustomerSource)}
            className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm"
          >
            {ALL_SOURCES.map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="text-xs font-semibold text-slate-600">Người giới thiệu</label>
            <button
              type="button"
              onClick={() => setAddingRef((v) => !v)}
              className="inline-flex items-center gap-0.5 text-xs font-bold text-sky-700"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Thêm
            </button>
          </div>
          <select
            value={referrerId}
            onChange={(e) => {
              setReferrerId(e.target.value);
              setCommissionTouched(false);
            }}
            className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm"
          >
            <option value="">Không có</option>
            {referrers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Chặng 6D: Chip chọn nhanh "Khách từ đâu?" theo các nhóm vừa đăng trong 14 ngày */}
      {recentPostedGroups14d.length > 0 && (
        <div className="space-y-1.5 rounded-2xl border border-sky-200 bg-sky-50/70 p-2.5">
          <div className="flex items-center justify-between text-xs font-bold text-sky-900">
            <span>Khách từ nhóm vừa đăng (14 ngày):</span>
            {sourceGroupId && (
              <button
                type="button"
                onClick={() => {
                  setSourceGroupId('');
                  setSourceGroupName('');
                }}
                className="text-rose-600 underline"
              >
                Bỏ chọn
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {recentPostedGroups14d.map((rg) => {
              const selected = sourceGroupId === rg.groupId;
              return (
                <button
                  key={rg.groupId}
                  type="button"
                  onClick={() => {
                    if (selected) {
                      setSourceGroupId('');
                      setSourceGroupName('');
                    } else {
                      setSourceGroupId(rg.groupId);
                      setSourceGroupName(rg.groupName);
                      if (rg.platform === 'zalo') setSource('zalo_tu_nhan');
                      else if (rg.platform === 'facebook') setSource('fb_tu_nhan');
                    }
                  }}
                  className={`min-h-11 rounded-xl px-3 py-2 text-xs font-extrabold ${
                    selected
                      ? 'bg-sky-600 text-white'
                      : 'border border-sky-200 bg-white text-sky-900 active:bg-sky-100'
                  }`}
                >
                  {rg.platform === 'zalo' ? 'Zalo' : rg.platform === 'facebook' ? 'FB' : 'Nhóm'}:{' '}
                  {rg.groupName}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {addingRef && (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3 space-y-2">
          <div className="text-xs font-bold text-sky-900">Thêm nhanh người giới thiệu</div>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={newRefName}
              onChange={(e) => setNewRefName(e.target.value)}
              placeholder="Tên (vd: Uyên)"
              className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm"
            />
            <input
              type="tel"
              value={newRefPhone}
              onChange={(e) => setNewRefPhone(e.target.value)}
              placeholder="SĐT (tùy chọn)"
              className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm"
            />
          </div>
          <button
            type="button"
            onClick={handleQuickAddReferrer}
            className="h-11 w-full rounded-xl bg-sky-600 text-sm font-bold text-white"
          >
            Lưu người giới thiệu
          </button>
        </div>
      )}

      {referrerId && (
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600">
            {status === 'da_xong'
              ? 'Hoa hồng giới thiệu (đ — sửa tay được)'
              : 'Hoa hồng dự kiến (đ — chỉ tính nợ khi Đã xong)'}
          </label>
          <input
            type="number"
            inputMode="numeric"
            value={commissionTouched ? commissionInput : String(effectiveCommission)}
            onChange={(e) => {
              setCommissionTouched(true);
              setCommissionInput(e.target.value);
            }}
            className="h-11 w-full rounded-xl border border-amber-300 bg-amber-50/40 px-3 font-bold text-amber-900"
          />
        </div>
      )}

      {/* Thanh Lợi nhuận dự kiến (ẩn mặc định theo 7A.1) */}
      {showCostProfit && (
        <div
          className={`flex items-center justify-between rounded-2xl px-4 py-3 ${
            profit >= 0 ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'
          }`}
        >
          <div>
            <div className="text-xs font-semibold">Lợi nhuận</div>
            <div className="text-xs opacity-80">
              Thu {formatMoney(collectedNum)} − Vốn {formatMoney(effectiveCost)}
              {effectiveCommission > 0 ? ` − HH ${formatMoney(effectiveCommission)}` : ''}
            </div>
          </div>
          <div className="text-xl font-extrabold">{formatMoney(profit)}</div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4 pb-24">
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>
      )}

      {/* 3 lối vào nhanh Nói / Chụp / Dán (Chặng 7C-1) */}
      {onOpenAiHub && (
        <div className="grid grid-cols-3 gap-2" aria-label="Nhập nhanh bằng AI">
          <button
            type="button"
            onClick={() => onOpenAiHub('voice')}
            className="flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-violet-200 bg-violet-50 px-2 text-sm font-bold text-violet-900 active:bg-violet-100"
          >
            <Mic className="h-4 w-4 shrink-0 text-violet-600" />
            Nói
          </button>
          <button
            type="button"
            onClick={() => onOpenAiHub('label')}
            className="flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-sky-200 bg-sky-50 px-2 text-sm font-bold text-sky-900 active:bg-sky-100"
          >
            <Camera className="h-4 w-4 shrink-0 text-sky-600" />
            Chụp
          </button>
          <button
            type="button"
            onClick={() => onOpenAiHub('chat')}
            className="flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-amber-200 bg-amber-50 px-2 text-sm font-bold text-amber-900 active:bg-amber-100"
          >
            <ClipboardPaste className="h-4 w-4 shrink-0 text-amber-600" />
            Dán
          </button>
        </div>
      )}

      {/* Thanh chọn chế độ đầu form: [Hẹn lịch] / [Làm xong] / [···] (Chặng 7C-2) */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <div className="grid flex-1 grid-cols-2 gap-1.5 rounded-2xl bg-slate-200/80 p-1">
            <button
              type="button"
              onClick={() => setStatus('hen')}
              className={`min-h-11 whitespace-nowrap rounded-xl px-3 text-sm font-extrabold transition ${
                status === 'hen' ? 'bg-sky-600 text-white shadow-xs' : 'text-slate-700'
              }`}
            >
              Hẹn lịch
            </button>
            <button
              type="button"
              onClick={() => setStatus('da_xong')}
              className={`min-h-11 whitespace-nowrap rounded-xl px-3 text-sm font-extrabold transition ${
                status === 'da_xong' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-700'
              }`}
            >
              Làm xong
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowStatusSheet(true)}
            aria-label="Trạng thái khác và Hủy"
            title="Trạng thái khác / Hủy"
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border transition ${
              isSecondaryStatus
                ? 'border-slate-800 bg-slate-800 text-white'
                : 'border-slate-200 bg-white text-slate-700 active:bg-slate-100'
            }`}
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
        </div>

        {isSecondaryStatus && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-300 bg-slate-100 px-3.5 py-2 text-sm">
            <span className="font-bold text-slate-800">
              Trạng thái: <strong className="text-slate-950">{STATUS_LABELS[status]}</strong>
            </span>
            <button
              type="button"
              onClick={() => setShowStatusSheet(true)}
              className="whitespace-nowrap font-extrabold text-sky-700 underline"
            >
              Đổi
            </button>
          </div>
        )}

        {/* Chặng 7B.4 (M0): Gợi ý nhỏ thêm vào Sổ khách hỏi giá khi chọn 1 trong 4 trạng thái hỏi giá */}
        {LEGACY_INQUIRY_JOB_STATUSES.has(status) && !linkedInquiry && !prefill?.convertInquiryId && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs">
            <span className="font-bold text-amber-950">Muốn được nhắc lại?</span>
            <button
              type="button"
              disabled={addingToInquiryBook}
              onClick={async () => {
                if (!currentJobIdForInquiry) {
                  onNotify('Hãy bấm Lưu việc trước rồi bấm Thêm vào Sổ khách hỏi giá.');
                  return;
                }
                setAddingToInquiryBook(true);
                try {
                  const res = await addJobToInquiryBookInDb(currentJobIdForInquiry);
                  if (res.inquiry) {
                    onNotify(
                      res.created
                        ? 'Đã thêm vào Sổ khách hỏi giá để nhắc theo lịch 7/7/7!'
                        : 'Việc này đã có trong Sổ khách hỏi giá.'
                    );
                  }
                } finally {
                  setAddingToInquiryBook(false);
                }
              }}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-amber-600 px-3 text-xs font-extrabold text-white active:bg-amber-700 disabled:opacity-60"
            >
              {addingToInquiryBook ? 'Đang thêm...' : 'Thêm vào Sổ khách hỏi giá'}
            </button>
          </div>
        )}
      </div>

      {/* PHẦN CĂN HỘ & KHÁCH HÀNG */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="truncate text-base font-extrabold text-slate-900">Căn hộ</h2>
          {!isEditing && (
            <div className="flex shrink-0 rounded-xl bg-slate-100 p-0.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => setAptMode('existing')}
                className={`min-h-11 whitespace-nowrap rounded-lg px-3 ${
                  aptMode === 'existing' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-500'
                }`}
              >
                Có sẵn
              </button>
              <button
                type="button"
                onClick={() => setAptMode('new')}
                className={`min-h-11 whitespace-nowrap rounded-lg px-3 ${
                  aptMode === 'new' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-500'
                }`}
              >
                Căn mới
              </button>
            </div>
          )}
        </div>

        {aptMode === 'existing' ? (
          <div className="space-y-2.5">
            {selectedApt ? (
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-3 py-2">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <span className="shrink-0 whitespace-nowrap rounded-lg bg-sky-600 px-2 py-0.5 text-xs font-extrabold text-white">
                    {selectedApt.normalizedUnitCode ||
                      selectedApt.unitCode ||
                      selectedApt.detailAddress ||
                      activeContact?.name ||
                      'Căn hộ'}
                  </span>
                  <span className="truncate text-sm font-bold text-slate-900">
                    {activeContact?.name || selectedApt.project}
                    {activeContact?.phone ? ` · ${activeContact.phone}` : ''}
                  </span>
                </div>
                {!isEditing && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAptId('');
                      setSelectedMachineId('');
                      setSelectedContactId('');
                      setRepeatRefDecision('pending');
                    }}
                    className="min-h-11 shrink-0 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 active:bg-slate-50"
                  >
                    Đổi
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={aptSearch}
                    onChange={(e) => setAptSearch(e.target.value)}
                    placeholder="Gõ mã căn (vd: A22308), tên, SĐT..."
                    className="h-12 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3 text-sm focus:border-sky-500 focus:outline-none"
                  />
                </div>
                {!aptSearch.trim() && filteredApartments.length > 0 && (
                  <div className="text-xs font-semibold text-slate-500">
                    Gần đây ({filteredApartments.length}) — gõ ở trên để tìm toàn bộ:
                  </div>
                )}
                <div className="max-h-52 space-y-1.5 overflow-y-auto">
                  {filteredApartments.length === 0 ? (
                    <div className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-500">
                      Không thấy căn phù hợp — bấm <strong>"Căn mới"</strong> ở góc trên để tạo ngay!
                    </div>
                  ) : (
                    filteredApartments.map((a) => {
                      const ctId =
                        a.currentTenantContactId ||
                        a.ownerContactId ||
                        a.occupancyHistory?.[a.occupancyHistory.length - 1]?.contactId;
                      const ct = ctId ? contactById.get(ctId) : undefined;
                      const codeLabel = a.normalizedUnitCode || a.unitCode || a.detailAddress;
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => {
                            setSelectedAptId(a.id);
                            setSelectedContactId(ct?.id ?? '');
                            if (ct) setSource(ct.source);
                            setRepeatRefDecision('pending');
                          }}
                          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left active:bg-sky-50"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-sm font-bold text-slate-900">
                              {codeLabel || ct?.name || 'Chưa có mã căn'}{' '}
                              <span className="text-xs font-normal text-slate-500">({a.project})</span>
                            </div>
                            <div className="truncate text-xs text-slate-600">
                              {ct?.name || 'Khách'} {ct?.phone ? `· ${ct.phone}` : ''}
                            </div>
                          </div>
                          <span className="shrink-0 whitespace-nowrap text-xs font-bold text-sky-700">
                            Chọn
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* Chọn vai trò cho người hỏi giá khi dùng căn có sẵn mà khách khác chủ/khách cũ (Chặng 7B.3 – B2) */}
            {selectedApt && pendingInquirerForExistingApt && (
              <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-3 space-y-2.5">
                <div className="text-xs font-extrabold text-amber-950">
                  Khách hỏi giá:{' '}
                  <span className="text-sky-900">
                    {pendingInquirerForExistingApt.name}
                    {pendingInquirerForExistingApt.phone
                      ? ` (${pendingInquirerForExistingApt.phone})`
                      : ''}
                  </span>{' '}
                  khác với khách hiện tại ({activeContact?.name || 'chưa rõ'}). Chọn vai trò trong căn này:
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setExistingAptInquirerRole('chu_nha')}
                    className={`min-h-11 rounded-xl border text-xs font-extrabold ${
                      existingAptInquirerRole === 'chu_nha'
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-amber-200 bg-white text-slate-700'
                    }`}
                  >
                    Chủ nhà
                  </button>
                  <button
                    type="button"
                    onClick={() => setExistingAptInquirerRole('khach_thue')}
                    className={`min-h-11 rounded-xl border text-xs font-extrabold ${
                      existingAptInquirerRole === 'khach_thue'
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-amber-200 bg-white text-slate-700'
                    }`}
                  >
                    Khách thuê
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setExistingAptInquirerRole('keep_existing')}
                  className={`min-h-11 w-full rounded-xl border px-3 text-xs font-bold ${
                    existingAptInquirerRole === 'keep_existing'
                      ? 'border-slate-700 bg-slate-800 text-white'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Cùng 1 người — giữ nguyên khách cũ ({activeContact?.name || 'Khách cũ'})
                </button>
              </div>
            )}

            {/* Chọn máy trong căn + bổ sung/sửa máy hoặc thêm máy mới */}
            {selectedApt && (() => {
              const selectedMachine = aptMachines.find((m) => m.id === selectedMachineId);
              const needsInfo = selectedMachine ? isMachineIncompleteForForm(selectedMachine) : false;

              return (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-600">Máy lọc nước</label>
                    {selectedMachine && !needsInfo && (
                      <button
                        type="button"
                        onClick={() => setMachineModal({ mode: 'edit', machine: selectedMachine })}
                        className="inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 active:bg-slate-100"
                      >
                        <Pencil className="h-3 w-3" />
                        Sửa máy
                      </button>
                    )}
                  </div>

                  {aptMachines.length > 0 ? (
                    <select
                      value={selectedMachineId}
                      onChange={(e) => {
                        if (e.target.value === '__add_new__') {
                          setMachineModal({ mode: 'add' });
                          return;
                        }
                        setSelectedMachineId(e.target.value);
                      }}
                      className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
                    >
                      {aptMachines.map((m) => (
                        <option key={m.id} value={m.id}>
                          {formatMachineDisplayName(m)}
                        </option>
                      ))}
                      <option value="__add_new__">+ Thêm máy mới</option>
                    </select>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setMachineModal({ mode: 'add' })}
                      className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-sky-300 bg-sky-50/50 text-xs font-extrabold text-sky-700"
                    >
                      <Plus className="h-4 w-4" />
                      + Thêm máy mới
                    </button>
                  )}

                  {selectedMachine && needsInfo && (
                    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                      <div>
                        <div className="text-xs font-extrabold text-amber-950">
                          Máy chưa rõ thông tin
                        </div>
                        <div className="text-xs text-amber-800">
                          Chưa đủ hãng, loại máy hoặc model — cập nhật trực tiếp giữ nguyên lịch sử thay lõi.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setMachineModal({ mode: 'edit', machine: selectedMachine })}
                        className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-amber-600 text-xs font-extrabold text-white shadow-2xs active:bg-amber-700"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Bổ sung thông tin máy
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        ) : (
          <div className="space-y-3">
            {/* Chip chọn nhanh dự án */}
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {POPULAR_PROJECTS.map((proj) => (
                <button
                  key={proj}
                  type="button"
                  onClick={() => setNewProject(proj)}
                  className={`min-h-11 shrink-0 whitespace-nowrap rounded-full px-3.5 text-xs font-bold ${
                    newProject === proj
                      ? 'bg-sky-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-600'
                  }`}
                >
                  {proj}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Dự án / Khu vực</label>
                <input
                  type="text"
                  value={newProject}
                  onChange={(e) => setNewProject(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Mã căn {normalizedPreview && <span className="text-sky-700">→ {normalizedPreview}</span>}
                </label>
                <input
                  type="text"
                  value={newUnitCode}
                  onChange={(e) => setNewUnitCode(e.target.value)}
                  placeholder="vd: A2.23.08"
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            {/* Xác nhận trùng mã căn cùng dự án (Chặng 7B.3 – B2) */}
            {duplicateUnitCandidate && (() => {
              const dupCtId =
                duplicateUnitCandidate.ownerContactId ||
                duplicateUnitCandidate.currentTenantContactId;
              const dupCt = dupCtId ? contactById.get(dupCtId) : undefined;
              const dupUnit =
                duplicateUnitCandidate.normalizedUnitCode || duplicateUnitCandidate.unitCode;
              const dupProj = duplicateUnitCandidate.project
                ? ` (${duplicateUnitCandidate.project})`
                : '';

              return (
                <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-3 space-y-2.5">
                  <div className="text-xs font-extrabold text-amber-950">
                    Căn {dupUnit}
                    {dupProj} đã có{dupCt?.name ? `, chủ/khách: ${dupCt.name}` : ''}.
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const inqPhone = normalizePhoneVN(newPhone);
                        const dupPhone = normalizePhoneVN(dupCt?.phone);
                        const inqName = newCustomerName.trim().toLowerCase();
                        const dupName = (dupCt?.name || '').trim().toLowerCase();
                        const hasInquirerInfo = Boolean(newCustomerName.trim() || inqPhone);
                        const isDifferentPerson =
                          hasInquirerInfo &&
                          ((inqPhone && dupPhone && inqPhone !== dupPhone) ||
                            (inqPhone && !dupPhone) ||
                            (inqName && dupName && inqName !== dupName));

                        setAptMode('existing');
                        setSelectedAptId(duplicateUnitCandidate.id);
                        const candMacs = machines.filter(
                          (m) => m.apartmentId === duplicateUnitCandidate.id
                        );
                        setSelectedMachineId(candMacs[0]?.id ?? '');
                        setSelectedContactId(
                          duplicateUnitCandidate.currentTenantContactId ||
                            duplicateUnitCandidate.ownerContactId ||
                            ''
                        );
                        if (isDifferentPerson) {
                          setPendingInquirerForExistingApt({
                            name: newCustomerName.trim() || newZaloName.trim() || 'Khách mới',
                            phone: newPhone.trim() || undefined,
                            zaloName: newZaloName.trim() || undefined,
                          });
                          setExistingAptInquirerRole(
                            duplicateUnitCandidate.ownerContactId ? 'khach_thue' : 'chu_nha'
                          );
                        } else {
                          setPendingInquirerForExistingApt(null);
                        }
                      }}
                      className="min-h-11 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
                    >
                      Dùng căn này
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDismissedDupUnitAptIds((prev) =>
                          prev.includes(duplicateUnitCandidate.id)
                            ? prev
                            : [...prev, duplicateUnitCandidate.id]
                        )
                      }
                      className="min-h-11 rounded-xl border border-amber-300 bg-white px-3 text-xs font-extrabold text-amber-950 active:bg-amber-100"
                    >
                      Tạo căn mới
                    </button>
                  </div>
                </div>
              );
            })()}

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Địa chỉ chi tiết (nếu là nhà riêng)
              </label>
              <input
                type="text"
                value={newDetailAddr}
                onChange={(e) => setNewDetailAddr(e.target.value)}
                placeholder="Số nhà, đường..."
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Tên khách</label>
                <input
                  type="text"
                  value={newCustomerName}
                  onChange={(e) => setNewCustomerName(e.target.value)}
                  placeholder="Chị Mai..."
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">SĐT</label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="09..."
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="mb-1 flex items-center justify-between gap-1">
                  <label className="text-xs font-semibold text-slate-600">Tên Zalo</label>
                  <button
                    type="button"
                    onClick={() =>
                      setNewZaloName(
                        buildZaloAutoKeyword({
                          name: newCustomerName,
                          apartment: {
                            unitCode: newUnitCode.trim(),
                            normalizedUnitCode: normalizeUnitCode(newUnitCode),
                            detailAddress: newDetailAddr.trim(),
                          },
                          template: settings.zaloSearchTemplate,
                          unitFormat: settings.zaloUnitFormat,
                        })
                      )
                    }
                    className="text-[11px] font-bold text-sky-700"
                  >
                    Mẫu tự động
                  </button>
                </div>
                <input
                  type="text"
                  value={newZaloName}
                  onChange={(e) => setNewZaloName(e.target.value)}
                  placeholder="Ví dụ: Trúc A2.23.08"
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Vai trò</label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as ContactRole)}
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm"
                >
                  <option value="chu_nha">Chủ nhà</option>
                  <option value="khach_thue">Khách thuê</option>
                  <option value="chua_ro">Chưa rõ</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Hãng máy</label>
                <input
                  type="text"
                  value={newBrand}
                  onChange={(e) => setNewBrand(e.target.value)}
                  placeholder="Karofi / Geyser..."
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Model máy</label>
                <input
                  type="text"
                  value={newModel}
                  onChange={(e) => setNewModel(e.target.value)}
                  placeholder="U95 / GS107..."
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* CHẾ ĐỘ 1: HẸN LỊCH (Căn hộ → Dịch vụ dự kiến → Ngày giờ → Ghi chú)   */}
      {/* ===================================================================== */}
      {isScheduleMode ? (
        <>
          {renderServicesAndPackagesCard('Dịch vụ dự kiến')}

          {/* Ngày giờ hẹn */}
          <section className="rounded-3xl border border-sky-200 bg-white p-4 shadow-xs space-y-3">
            <h2 className="text-base font-extrabold text-slate-900">Ngày &amp; giờ hẹn</h2>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-sky-700">Ngày hẹn làm</label>
                <input
                  type="date"
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="h-11 w-full rounded-xl border border-sky-400 bg-sky-50/40 px-3 text-sm font-bold"
                />
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-semibold text-sky-700">
                  <Clock className="h-3.5 w-3.5" />
                  Giờ bắt đầu
                </label>
                <input
                  type="time"
                  value={scheduledTime}
                  onChange={(e) => setScheduledTime(e.target.value)}
                  className="h-11 w-full rounded-xl border border-sky-300 bg-white px-3 text-sm font-extrabold text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Thời lượng (phút)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={10}
                  max={480}
                  value={durationTouched ? durationInput : String(effectiveDurationMinutes)}
                  onChange={(e) => {
                    setDurationTouched(true);
                    setDurationInput(e.target.value);
                  }}
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Ngày liên hệ</label>
                <input
                  type="date"
                  value={contactDate}
                  onChange={(e) => setContactDate(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            {/* Nút chọn nhanh giờ Sáng / Chiều / Tối */}
            <div className="space-y-1.5 rounded-2xl bg-sky-50/60 p-2.5">
              {QUICK_TIME_GROUPS.map((grp) => (
                <div key={grp.label} className="flex items-center gap-1.5">
                  <span className="w-11 shrink-0 text-xs font-bold text-slate-500">
                    {grp.label}
                  </span>
                  <div className="flex flex-1 flex-wrap gap-1.5">
                    {grp.times.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setScheduledTime(t)}
                        className={`min-h-9 whitespace-nowrap rounded-lg px-2.5 text-xs font-extrabold ${
                          scheduledTime === t
                            ? 'bg-sky-600 text-white shadow-2xs'
                            : 'border border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        {t.replace(':00', 'h')}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* CẢNH BÁO TRÙNG LỊCH */}
            {scheduleConflicts.length > 0 && (
              <div className="rounded-xl border-2 border-rose-400 bg-rose-50 p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-rose-800">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                  Cảnh báo trùng lịch (đã tính thời lượng + di chuyển)!
                </div>
                {scheduleConflicts.map((c) => (
                  <div
                    key={c.job.id}
                    className="rounded-lg border border-rose-200 bg-white/90 px-2.5 py-1.5 text-xs font-bold text-rose-900"
                  >
                    Trùng lịch với {c.unitLabel} – {c.contactName} – {c.timeRange}
                    <span className="block text-[11px] font-medium text-rose-700">
                      {c.isDirectOverlap
                        ? 'Chồng giờ trực tiếp'
                        : `Cần ${c.travelMinutes} phút di chuyển (${c.sameBuilding ? 'cùng tòa' : 'khác khu vực'})`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* GỢI Ý 3 GIỜ TRỐNG GẦN NHẤT */}
            {slotSuggestions.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1 text-xs font-bold text-slate-600">
                  <Navigation className="h-3.5 w-3.5 text-emerald-600" />
                  Gợi ý giờ trống gần nhất:
                </div>
                <div className="flex flex-col gap-1.5">
                  {slotSuggestions.map((slot) => (
                    <button
                      key={`${slot.date}-${slot.startTime}`}
                      type="button"
                      onClick={() => {
                        setScheduledDate(slot.date);
                        setScheduledTime(slot.startTime);
                        onNotify(
                          `Đã chọn ${slot.startTime} ngày ${formatDateVN(slot.date)}${slot.reason ? ` (${slot.reason})` : ''}`
                        );
                      }}
                      className={`flex min-h-11 items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-bold active:scale-[0.99] ${
                        slot.isRouteGrouped
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                          : 'border-slate-200 bg-white text-slate-800'
                      }`}
                    >
                      <div>
                        <span className="font-extrabold">
                          {slot.startTime}–{slot.endTime}
                        </span>{' '}
                        <span className="text-slate-500">
                          {slot.isSameDay ? '(cùng ngày)' : `(${formatDateVN(slot.date)})`}
                        </span>
                        {slot.reason && (
                          <span className="ml-1.5 inline-block rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                            {slot.reason}
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-extrabold text-sky-700">Chọn</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isEditing && (
              <button
                type="button"
                onClick={handleAddCurrentToCalendar}
                className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-sky-300 bg-sky-50 text-xs font-extrabold text-sky-800 active:bg-sky-100"
              >
                <CalendarPlus className="h-4 w-4" />
                Thêm vào lịch điện thoại
              </button>
            )}
          </section>

          {/* Ghi chú (+ mục thu gọn Giá dự kiến / Nguồn / NGT để giữ nguyên luồng Chốt từ Sổ hỏi giá) */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Ghi chú</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Tình trạng máy, giờ hẹn, lưu ý..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setShowScheduleExtras((v) => !v)}
              className="flex min-h-11 w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700"
            >
              <span>
                Giá dự kiến, Nguồn &amp; Người giới thiệu
                {collectedNum > 0 ? ` (${formatMoney(collectedNum)})` : ''}
                {(() => {
                  const dep = getActivePaymentEntries({ payments: paymentEntries }).reduce(
                    (s, p) => s + (p.amount || 0),
                    0
                  );
                  return dep > 0 ? ` · Đã cọc ${formatMoney(dep)}` : '';
                })()}
              </span>
              <ChevronDown
                className={`h-4 w-4 text-slate-400 transition-transform ${
                  showScheduleExtras ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showScheduleExtras && (
              <div className="space-y-3 border-t border-slate-100 pt-3">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleToggleShowCostProfit}
                    aria-label={showCostProfit ? 'Ẩn vốn/lãi' : 'Hiện vốn/lãi'}
                    className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 active:bg-slate-100"
                  >
                    {showCostProfit ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    {showCostProfit ? 'Ẩn vốn/lãi' : 'Hiện vốn/lãi'}
                  </button>
                </div>
                {renderMoneySourceReferrerInner()}
              </div>
            )}
          </section>
        </>
      ) : (
        /* ===================================================================== */
        /* CHẾ ĐỘ 2: LÀM XONG (và các trạng thái khác từ "···")                 */
        /* Thứ tự: Căn hộ → Dịch vụ & gói → Vật tư → TDS → Tiền & TT → Ghi chú  */
        /* ===================================================================== */
        <>
          {renderServicesAndPackagesCard('Dịch vụ & gói')}

          {/* VẬT TƯ */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-slate-900">
                Vật tư ({items.length}
                {showCostProfit ? ` · Vốn ${formatMoney(itemsCostSum)}` : ''})
              </h2>
              <button
                type="button"
                onClick={() => setShowMatPicker(true)}
                className="flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-extrabold text-sky-700 active:bg-sky-100"
              >
                <Plus className="h-4 w-4" />
                Thêm vật tư
              </button>
            </div>

            {items.length === 0 ? (
              <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-500">
                Chưa chọn vật tư nào — chọn Gói mẫu ở trên hoặc bấm "+ Thêm vật tư".
              </p>
            ) : (
              <div className="space-y-1.5">
                {items.map((it, idx) => (
                  <div
                    key={`${it.materialId ?? it.name}_${idx}`}
                    className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-900">{it.name}</div>
                      <div className="text-xs text-slate-500">
                        {showCostProfit ? (
                          <>
                            Nhập {formatMoney(it.importPrice)} × {it.quantity} ={' '}
                            <strong>{formatMoney(it.importPrice * it.quantity)}</strong>
                          </>
                        ) : (
                          <>Số lượng: {it.quantity}</>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateItemQty(idx, -1)}
                        className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700"
                      >
                        {it.quantity === 1 ? (
                          <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        ) : (
                          <Minus className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <span className="w-6 text-center text-sm font-bold">{it.quantity}</span>
                      <button
                        type="button"
                        onClick={() => updateItemQty(idx, 1)}
                        className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* TDS 3 ĐIỂM ĐO */}
          <section className="rounded-3xl border border-cyan-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-base font-extrabold text-slate-900">
                <Droplets className="h-5 w-5 text-cyan-600" />
                Chỉ số TDS
              </h2>
              <div>
                <input
                  ref={tdsFileRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const avail = getAiAvailability(settings, 'tds_reader');
                    if (!avail.available) {
                      onNotify(avail.reason || 'Chưa cấu hình AI.');
                      return;
                    }
                    const targetSlot = pendingTdsAiSlotRef.current;
                    setTdsAiBusy(true);
                    try {
                      const comp = await compressImageForAI(file);
                      const res = await runTdsReaderAI({
                        image: { mimeType: comp.mimeType, base64Data: comp.base64 },
                        targetFieldLabel: TDS_FIELD_LABELS[targetSlot],
                      });
                      const val = res.singleReading ?? res.tdsOut ?? res.tdsIn;
                      if (val !== undefined) {
                        if (targetSlot === 'tdsFeed') {
                          setTdsFeedInput(String(val));
                        } else if (targetSlot === 'tdsAfterRo') {
                          setTdsAfterRoInput(String(val));
                          setTdsLegacyUncertainPoint(false);
                        } else {
                          setTdsAfterFunctionalInput(String(val));
                        }
                        onNotify(`AI đã điền ${TDS_FIELD_LABELS[targetSlot]}: ${val} ppm!`);
                      } else {
                        onNotify('Không đọc được số trên ảnh bút TDS — vui lòng nhập tay.');
                      }
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'Không đọc được ảnh bút TDS.');
                    } finally {
                      setTdsAiBusy(false);
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={tdsAiBusy || !getAiAvailability(settings, 'tds_reader').available}
                  onClick={() => setShowTdsSlotPicker((v) => !v)}
                  title={getAiAvailability(settings, 'tds_reader').reason}
                  className="flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl bg-cyan-600 px-3 text-xs font-extrabold text-white active:bg-cyan-700 disabled:opacity-45"
                >
                  {tdsAiBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                  Chụp bút TDS
                </button>
              </div>
            </div>

            {showTdsSlotPicker && (
              <div className="rounded-2xl border border-cyan-300 bg-cyan-50/50 p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-cyan-950">
                    Bạn đang chụp bút TDS cho ô nào?
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowTdsSlotPicker(false)}
                    className="text-xs font-bold text-slate-500"
                  >
                    Đóng
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-1.5">
                  {TDS_FIELD_ORDER.map((slot, idx) => (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => {
                        pendingTdsAiSlotRef.current = slot;
                        setShowTdsSlotPicker(false);
                        tdsFileRef.current?.click();
                      }}
                      className="flex min-h-11 items-center justify-between rounded-xl border border-cyan-200 bg-white px-3 text-xs font-extrabold text-cyan-950 active:bg-cyan-100"
                    >
                      <span>
                        {idx + 1}. {TDS_FIELD_LABELS[slot]}
                      </span>
                      <Camera className="h-4 w-4 text-cyan-600" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block truncate text-[11px] font-semibold text-cyan-900">
                  1. Nước cấp
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={tdsFeedInput}
                  onChange={(e) => setTdsFeedInput(e.target.value)}
                  placeholder="120"
                  className="h-11 w-full rounded-xl border border-cyan-300 bg-white px-2.5 text-center text-sm font-bold"
                />
              </div>

              <div>
                <label className="mb-1 block truncate text-[11px] font-semibold text-cyan-900">
                  2. Sau RO
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={tdsAfterRoInput}
                  onChange={(e) => {
                    setTdsAfterRoInput(e.target.value);
                    if (tdsLegacyUncertainPoint) setTdsLegacyUncertainPoint(false);
                  }}
                  placeholder="15"
                  className="h-11 w-full rounded-xl border border-cyan-300 bg-white px-2.5 text-center text-sm font-bold"
                />
              </div>

              <div>
                <label className="mb-1 block truncate text-[11px] font-semibold text-cyan-900">
                  3. Sau khoáng
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={tdsAfterFunctionalInput}
                  onChange={(e) => setTdsAfterFunctionalInput(e.target.value)}
                  placeholder="45"
                  className="h-11 w-full rounded-xl border border-cyan-300 bg-white px-2.5 text-center text-sm font-bold"
                />
              </div>
            </div>

            {tdsLegacyUncertainPoint && tdsAfterRoInput.trim() !== '' && (
              <p className="rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">
                ? {TDS_LEGACY_UNCERTAIN_NOTE}
              </p>
            )}

            {(tdsAfterRoInput.trim() !== '' || tdsAfterFunctionalInput.trim() !== '') && (() => {
              const preview = evaluateSingleTdsPreview({
                machineId: selectedMachineId || undefined,
                draftTdsFeed: tdsFeedInput.trim() !== '' ? Number(tdsFeedInput) : undefined,
                draftTdsAfterRo:
                  tdsAfterRoInput.trim() !== '' ? Number(tdsAfterRoInput) : undefined,
                draftTdsAfterFunctional:
                  tdsAfterFunctionalInput.trim() !== ''
                    ? Number(tdsAfterFunctionalInput)
                    : undefined,
                draftLegacyUncertainPoint: tdsLegacyUncertainPoint,
                draftDateISO: executionDate || todayISO(),
                excludeJobId: prefill?.jobId,
                jobs: allJobs,
                settings,
              });
              return (
                <div className="space-y-1.5">
                  {preview.needsRoCheck && (
                    <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
                      Nên kiểm tra màng RO: {preview.warningDetail}
                    </p>
                  )}
                  {preview.functionalAbnormal && preview.functionalNoteDetail && (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                      {preview.functionalNote}: {preview.functionalNoteDetail}
                    </p>
                  )}
                </div>
              );
            })()}
          </section>

          {/* TIỀN & THANH TOÁN */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-slate-900">Tiền &amp; thanh toán</h2>
              <button
                type="button"
                onClick={handleToggleShowCostProfit}
                aria-label={showCostProfit ? 'Ẩn vốn/lãi' : 'Hiện vốn/lãi'}
                className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 active:bg-slate-100"
              >
                {showCostProfit ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                {showCostProfit ? 'Ẩn vốn/lãi' : 'Hiện vốn/lãi'}
              </button>
            </div>

            {renderMoneySourceReferrerInner()}

            {/* Thanh toán nhiều lần & QR chuyển khoản VietQR */}
            {(() => {
              const derivedPay = derivePaymentFieldsFromHistory(
                collectedNum,
                paymentEntries,
                createDefaultNewJobPaymentStatus(collectedNum)
              );
              const activePayEntries = getActivePaymentEntries({ payments: paymentEntries });
              const remainingDebt = Math.max(0, collectedNum - derivedPay.paidAmount);
              const isZero = collectedNum <= 0;

              const handleQuickPayMode = (target: PaymentStatus) => {
                const devId = getLocalDeviceId();
                const now = new Date().toISOString();
                const baseDate = executionDate || todayISO();
                if (target === 'chua_thu') {
                  setPaymentEntries((prev) =>
                    prev.map((p) => ({ ...p, deleted: true, updatedAt: now, deviceId: devId }))
                  );
                  setShowAddPaymentRow(false);
                  return;
                }
                if (target === 'thu_mot_phan') {
                  setEditingPaymentId(null);
                  setPayDraftAmount(remainingDebt > 0 ? String(Math.round(remainingDebt / 2)) : '');
                  setPayDraftDate(baseDate);
                  setPayDraftMethod('tien_mat');
                  setPayDraftNote('');
                  setShowAddPaymentRow(true);
                  return;
                }
                const method: PaymentMethod =
                  target === 'da_chuyen_khoan' ? 'chuyen_khoan' : 'tien_mat';
                if (remainingDebt > 0) {
                  setPaymentEntries((prev) => [
                    ...prev,
                    {
                      id: newUUID(),
                      amount: remainingDebt,
                      date: baseDate,
                      method,
                      source: 'manual',
                      createdAt: now,
                      updatedAt: now,
                      deviceId: devId,
                      deleted: false,
                    },
                  ]);
                } else if (activePayEntries.length > 0) {
                  const lastId = activePayEntries[activePayEntries.length - 1].id;
                  setPaymentEntries((prev) =>
                    prev.map((p) =>
                      p.id === lastId ? { ...p, method, updatedAt: now, deviceId: devId } : p
                    )
                  );
                }
                setShowAddPaymentRow(false);
              };

              const handleSavePaymentEntryDraft = () => {
                const amt = Math.max(
                  0,
                  Math.round(Number(payDraftAmount.replace(/[^\d]/g, '')) || 0)
                );
                if (amt <= 0) {
                  onNotify('Hãy nhập số tiền thu lớn hơn 0đ.');
                  return;
                }
                const devId = getLocalDeviceId();
                const now = new Date().toISOString();
                if (editingPaymentId) {
                  setPaymentEntries((prev) =>
                    prev.map((p) =>
                      p.id === editingPaymentId
                        ? {
                            ...p,
                            amount: amt,
                            date: payDraftDate || todayISO(),
                            method: payDraftMethod,
                            note: payDraftNote.trim() || undefined,
                            updatedAt: now,
                            deviceId: devId,
                          }
                        : p
                    )
                  );
                } else {
                  setPaymentEntries((prev) => [
                    ...prev,
                    {
                      id: newUUID(),
                      amount: amt,
                      date: payDraftDate || todayISO(),
                      method: payDraftMethod,
                      source: 'manual',
                      note: payDraftNote.trim() || undefined,
                      createdAt: now,
                      updatedAt: now,
                      deviceId: devId,
                      deleted: false,
                    },
                  ]);
                }
                setEditingPaymentId(null);
                setShowAddPaymentRow(false);
                setPayDraftAmount('');
                setPayDraftNote('');
              };

              const isDoneStatus = status === 'da_xong';
              const isCancelledStatus = status === 'huy';
              return (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800">
                      <Wallet className="h-4 w-4 text-emerald-600" />
                      {isZero
                        ? '0đ — không công nợ'
                        : !isDoneStatus && !isCancelledStatus && derivedPay.paidAmount > 0
                          ? `Đã cọc ${formatMoney(derivedPay.paidAmount)} (chưa tính nợ)`
                          : !isDoneStatus
                            ? 'Chưa làm xong — chưa tính công nợ'
                            : PAYMENT_STATUS_LABELS[derivedPay.paymentStatus]}
                    </span>
                    {!isZero && remainingDebt > 0 && !isCancelledStatus && (
                      <button
                        type="button"
                        onClick={() => setShowQrModal(true)}
                        className="flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        QR chuyển khoản
                      </button>
                    )}
                  </div>

                  {isZero ? (
                    <p className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
                      Việc 0đ (bảo hành / miễn phí): không tính công nợ và không tạo mã QR.
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            'chua_thu',
                            'da_thu_tien_mat',
                            'da_chuyen_khoan',
                            'thu_mot_phan',
                          ] as PaymentStatus[]
                        ).map((ps) => (
                          <button
                            key={ps}
                            type="button"
                            onClick={() => handleQuickPayMode(ps)}
                            className={`min-h-11 rounded-xl border px-2 text-xs font-bold transition ${
                              derivedPay.paymentStatus === ps
                                ? ps === 'chua_thu'
                                  ? 'border-rose-500 bg-rose-50 text-rose-800'
                                  : ps === 'thu_mot_phan'
                                    ? 'border-amber-500 bg-amber-50 text-amber-800'
                                    : 'border-emerald-500 bg-emerald-50 text-emerald-800'
                                : 'border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            {PAYMENT_STATUS_LABELS[ps]}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
                        <div>
                          <span className="text-slate-500">
                            {isDoneStatus ? 'Đã thu: ' : 'Đã cọc: '}
                          </span>
                          <strong className="text-emerald-700">
                            {formatMoney(derivedPay.paidAmount)}
                          </strong>
                          <span className="mx-1.5 text-slate-300">|</span>
                          {isDoneStatus ? (
                            <>
                              <span className="text-slate-500">Còn nợ: </span>
                              <strong className={remainingDebt > 0 ? 'text-rose-600' : 'text-slate-700'}>
                                {formatMoney(remainingDebt)}
                              </strong>
                            </>
                          ) : (
                            <>
                              <span className="text-slate-500">Nợ: </span>
                              <strong className="text-slate-700">0đ</strong>
                              {remainingDebt > 0 && !isCancelledStatus && (
                                <span className="text-slate-500">
                                  {' '}
                                  (còn {formatMoney(remainingDebt)} khi xong)
                                </span>
                              )}
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPaymentId(null);
                            setPayDraftAmount(remainingDebt > 0 ? String(remainingDebt) : '');
                            setPayDraftDate(executionDate || todayISO());
                            setPayDraftMethod('chuyen_khoan');
                            setPayDraftNote('');
                            setShowAddPaymentRow((v) => !v);
                          }}
                          className="whitespace-nowrap rounded-lg bg-sky-50 px-2 py-1 text-xs font-extrabold text-sky-700"
                        >
                          + Lần thu
                        </button>
                      </div>

                      {activePayEntries.length > 0 && (
                        <div className="space-y-1.5">
                          {activePayEntries.map((entry) => (
                            <div
                              key={entry.id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <strong className="text-emerald-700">
                                    {formatMoney(entry.amount)}
                                  </strong>
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                                    {PAYMENT_METHOD_LABELS[entry.method]}
                                  </span>
                                  <span className="text-[11px] text-slate-500">
                                    {formatDateVN(entry.date)} · {PAYMENT_SOURCE_LABELS[entry.source]}
                                  </span>
                                </div>
                                {entry.note && (
                                  <p className="truncate text-[11px] text-slate-500">{entry.note}</p>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPaymentId(entry.id);
                                    setPayDraftAmount(String(entry.amount));
                                    setPayDraftDate(entry.date);
                                    setPayDraftMethod(entry.method);
                                    setPayDraftNote(entry.note || '');
                                    setShowAddPaymentRow(true);
                                  }}
                                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-600"
                                  aria-label="Sửa lần thu"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (
                                      !window.confirm(
                                        `Xác nhận xóa lần thu ${formatMoney(entry.amount)} ngày ${formatDateVN(entry.date)}?`
                                      )
                                    ) {
                                      return;
                                    }
                                    const devId = getLocalDeviceId();
                                    const now = new Date().toISOString();
                                    setPaymentEntries((prev) =>
                                      prev.map((p) =>
                                        p.id === entry.id
                                          ? { ...p, deleted: true, updatedAt: now, deviceId: devId }
                                          : p
                                      )
                                    );
                                  }}
                                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-50 text-rose-600"
                                  aria-label="Xóa lần thu"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {showAddPaymentRow && (
                        <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-2.5 space-y-2">
                          <div className="flex items-center justify-between text-xs font-extrabold text-amber-900">
                            <span>{editingPaymentId ? 'Sửa lần thu' : 'Ghi thêm lần thu tiền'}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setShowAddPaymentRow(false);
                                setEditingPaymentId(null);
                              }}
                              className="text-slate-500"
                            >
                              Đóng
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="number"
                              inputMode="numeric"
                              value={payDraftAmount}
                              onChange={(e) => setPayDraftAmount(e.target.value)}
                              placeholder="Số tiền (đ)"
                              className="h-11 rounded-xl border border-slate-300 bg-white px-2.5 text-sm font-bold"
                            />
                            <input
                              type="date"
                              value={payDraftDate}
                              onChange={(e) => setPayDraftDate(e.target.value)}
                              className="h-11 rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(['tien_mat', 'chuyen_khoan'] as PaymentMethod[]).map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setPayDraftMethod(m)}
                                className={`h-11 rounded-xl border text-xs font-bold ${
                                  payDraftMethod === m
                                    ? 'border-emerald-600 bg-emerald-600 text-white'
                                    : 'border-slate-200 bg-white text-slate-700'
                                }`}
                              >
                                {PAYMENT_METHOD_LABELS[m]}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            value={payDraftNote}
                            onChange={(e) => setPayDraftNote(e.target.value)}
                            placeholder="Ghi chú (tùy chọn, vd: Đợt 1 đặt cọc)"
                            className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm"
                          />
                          <button
                            type="button"
                            onClick={handleSavePaymentEntryDraft}
                            className="h-11 w-full rounded-xl bg-emerald-600 text-sm font-extrabold text-white active:bg-emerald-700"
                          >
                            {editingPaymentId ? 'Cập nhật lần thu' : 'Lưu lần thu này'}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            {/* Bảo hành & Nút Gửi phiếu dịch vụ (khi Đã xong) */}
            {status === 'da_xong' && (
              <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 space-y-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-sky-900">
                    Ghi chú bảo hành trên Phiếu dịch vụ
                  </label>
                  <input
                    type="text"
                    value={warrantyText}
                    onChange={(e) => setWarrantyText(e.target.value)}
                    placeholder="Mặc định: Bảo hành kỹ thuật lắp đặt & rò rỉ nước 30 ngày"
                    className="h-11 w-full rounded-xl border border-sky-200 bg-white px-3 text-sm font-semibold"
                  />
                </div>
                {isEditing && loadedExistingJob && (
                  <button
                    type="button"
                    onClick={() => setReceiptJob(loadedExistingJob)}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-extrabold text-white active:bg-sky-700"
                  >
                    <FileImage className="h-4 w-4" />
                    Tạo &amp; Gửi Phiếu dịch vụ
                  </button>
                )}
              </div>
            )}
          </section>

          {/* NGÀY THI CÔNG & GHI CHÚ */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <h2 className="text-base font-extrabold text-slate-900">Ngày &amp; Ghi chú</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-emerald-700">
                  Ngày thi công
                </label>
                <input
                  type="date"
                  value={executionDate}
                  onChange={(e) => setExecutionDate(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Ngày liên hệ
                </label>
                <input
                  type="date"
                  value={contactDate}
                  onChange={(e) => setContactDate(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
            {isDateBeforeAuditBaseline(executionDate, latestStockAudit) && latestStockAudit && (
              <p className="text-xs font-bold text-amber-800">
                Trước kỳ kiểm kho ({formatDateVN(latestStockAudit.auditDate)}) – không ảnh hưởng tồn
              </p>
            )}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Ghi chú</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Tình trạng máy, lưu ý..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
          </section>
        </>
      )}

      {/* Thư viện Ảnh hiện trạng khi đang xem/sửa 1 công việc */}
      {isEditing && prefill?.jobId && selectedAptId && (
        <PhotoGallery
          apartmentId={selectedAptId}
          jobId={prefill.jobId}
          machineId={selectedMachineId || undefined}
          title="Ảnh hiện trạng công việc"
          shareCaption={`Ảnh máy lọc nước ${selectedApt?.normalizedUnitCode || selectedApt?.unitCode || ''}`}
          onNotify={onNotify}
        />
      )}

      {/* Nút Lưu dính đáy màn kèm tổng tiền (Chặng 7C-2) */}
      <div className="sticky bottom-20 z-20 rounded-2xl border border-slate-200 bg-white/95 p-2 shadow-lg backdrop-blur">
        <button
          type="button"
          disabled={saving}
          onClick={handleSaveJob}
          className={`flex h-13 w-full items-center justify-between gap-2 rounded-xl px-4 text-sm font-extrabold text-white shadow-sm disabled:opacity-60 ${
            status === 'da_xong'
              ? 'bg-emerald-600 active:bg-emerald-700'
              : status === 'huy'
                ? 'bg-rose-600 active:bg-rose-700'
                : 'bg-sky-600 active:bg-sky-700'
          }`}
        >
          <span className="flex items-center gap-2 whitespace-nowrap">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            {saving
              ? 'Đang lưu...'
              : isEditing
                ? 'Lưu cập nhật'
                : status === 'da_xong'
                  ? 'Lưu & Hoàn thành'
                  : status === 'hen'
                    ? 'Lưu lịch hẹn'
                    : `Lưu (${STATUS_LABELS[status]})`}
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-lg bg-white/20 px-2.5 py-1 text-sm font-black">
            {formatMoney(collectedNum)}
          </span>
        </button>
      </div>

      {/* Bottom sheet "···": chọn mọi trạng thái khác (Hủy, Mới liên hệ, Đã báo giá, Đợi phản hồi, Không phản hồi) + Xóa việc */}
      {showStatusSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3"
          onClick={() => setShowStatusSheet(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-2.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">Trạng thái khác</h3>
                <p className="text-xs text-slate-500">
                  Dữ liệu bạn đã nhập sẽ được giữ nguyên khi chuyển trạng thái.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStatusSheet(false)}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600"
                aria-label="Đóng"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              {SECONDARY_JOB_STATUSES.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setStatus(st);
                    setShowStatusSheet(false);
                  }}
                  className={`flex min-h-11 w-full items-center justify-between rounded-xl border px-3.5 text-sm font-bold ${
                    status === st
                      ? st === 'huy'
                        ? 'border-rose-500 bg-rose-50 text-rose-800'
                        : 'border-sky-600 bg-sky-50 text-sky-900'
                      : st === 'huy'
                        ? 'border-rose-200 bg-white text-rose-700 active:bg-rose-50'
                        : 'border-slate-200 bg-white text-slate-800 active:bg-slate-50'
                  }`}
                >
                  <span>{STATUS_LABELS[st]}</span>
                  {status === st && <Check className="h-4 w-4" />}
                </button>
              ))}
            </div>

            {isEditing && prefill?.jobId && (
              <div className="border-t border-slate-100 pt-2.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    setShowStatusSheet(false);
                    const ok = window.confirm(
                      'Xóa công việc này? Nếu việc này đã trừ kho vật tư, app sẽ tự động HOÀN KHO lại.'
                    );
                    if (!ok) return;
                    await softDeleteJobWithStockRefund(prefill.jobId!);
                    onNotify('Đã xóa công việc (và tự hoàn kho nếu có).');
                    onDone();
                  }}
                  className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 text-sm font-extrabold text-rose-700 active:bg-rose-100"
                >
                  <Trash2 className="h-4 w-4" />
                  Xóa công việc này (tự hoàn kho)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal bổ sung / sửa máy hiện tại hoặc thêm máy mới */}
      {machineModal && selectedApt && (
        <MachineFormModal
          apartmentId={selectedApt.id}
          machine={machineModal.mode === 'edit' ? machineModal.machine : undefined}
          title={
            machineModal.mode === 'edit'
              ? 'Bổ sung / Sửa thông tin máy'
              : 'Thêm máy lọc nước mới'
          }
          onClose={() => setMachineModal(null)}
          onSaved={(savedMachineId) => {
            setSelectedMachineId(savedMachineId);
            setMachineModal(null);
          }}
          onNotify={onNotify}
        />
      )}

      {/* Modal QR chuyển khoản offline (Chặng 6B + 6B.1: dùng paymentEngine) */}
      {showQrModal && (() => {
        const derivedForQr = derivePaymentFieldsFromHistory(
          collectedNum,
          paymentEntries,
          createDefaultNewJobPaymentStatus(collectedNum)
        );
        const qrRemaining = Math.max(0, collectedNum - derivedForQr.paidAmount);
        return (
          <VietQrModal
            bankAccount={settings.bankAccount}
            initialAmount={qrRemaining}
            initialDescription={buildDefaultTransferNote({
              unitCode:
                aptMode === 'existing'
                  ? selectedApt?.normalizedUnitCode || selectedApt?.unitCode
                  : newUnitCode,
              project: aptMode === 'existing' ? selectedApt?.project : newProject,
              dateISO: status === 'da_xong' ? executionDate : scheduledDate,
            })}
            subtitle={
              aptMode === 'existing'
                ? `${selectedApt?.normalizedUnitCode || selectedApt?.unitCode || ''} — ${activeContact?.name || ''}`
                : `${newUnitCode} — ${newCustomerName}`
            }
            onMarkTransferred={() => {
              if (qrRemaining > 0) {
                const now = new Date().toISOString();
                setPaymentEntries((prev) => [
                  ...prev,
                  {
                    id: newUUID(),
                    amount: qrRemaining,
                    date: todayISO(),
                    method: 'chuyen_khoan',
                    source: 'manual',
                    createdAt: now,
                    updatedAt: now,
                    deviceId: getLocalDeviceId(),
                    deleted: false,
                  },
                ]);
              }
              onNotify('Đã ghi nhận "Đã chuyển khoản" — bấm Lưu để hoàn tất!');
            }}
            onOpenBankSettings={
              onOpenSettingsSection
                ? () => onOpenSettingsSection('bank')
                : undefined
            }
            onClose={() => setShowQrModal(false)}
            onNotify={onNotify}
          />
        );
      })()}

      {/* Modal Phiếu dịch vụ gửi khách / chủ nhà (Chặng 6B + 6B.1) */}
      {receiptJob && (() => {
        const derivedForReceipt = derivePaymentFieldsFromHistory(
          collectedNum,
          paymentEntries,
          createDefaultNewJobPaymentStatus(collectedNum)
        );
        return (
          <ServiceReceiptModal
            job={{
              ...receiptJob,
              collectedAmount: collectedNum,
              payments: paymentEntriesInitialized ? derivedForReceipt.payments : receiptJob.payments,
              paymentStatus: derivedForReceipt.paymentStatus,
              paidAmount: derivedForReceipt.paidAmount,
              paidDate: derivedForReceipt.paidDate,
              tdsFeed: tdsFeedInput.trim() !== '' ? Number(tdsFeedInput) : receiptJob.tdsFeed,
              tdsAfterRo:
                tdsAfterRoInput.trim() !== '' ? Number(tdsAfterRoInput) : receiptJob.tdsAfterRo,
              tdsAfterFunctional:
                tdsAfterFunctionalInput.trim() !== ''
                  ? Number(tdsAfterFunctionalInput)
                  : receiptJob.tdsAfterFunctional,
              tdsLegacyUncertainPoint:
                tdsAfterRoInput.trim() !== ''
                  ? tdsLegacyUncertainPoint || undefined
                  : receiptJob.tdsLegacyUncertainPoint,
              warrantyText: warrantyText.trim() || receiptJob.warrantyText,
              inspectionFindings: normalizeInspectionFindings(inspectionFindings),
              notes: notes.trim() || receiptJob.notes,
            }}
            onClose={() => setReceiptJob(null)}
            onNotify={onNotify}
          />
        );
      })()}

      {/* Modal Chẩn đoán sự cố AI (Chặng 6B + 6F) */}
      {showTroubleshooter && (
        <TroubleshooterModal
          initialApartmentId={selectedAptId || undefined}
          initialMachineId={selectedMachineId || undefined}
          initialDescription={notes}
          onApplyMaterialsToCurrentJob={({
            symptoms: sym,
            suggestedMaterialIds: matIds,
            inspectionFindings: nextFindings,
          }) => {
            setSymptoms(sym);
            setSuggestedMaterialIds(matIds);
            if (nextFindings && nextFindings.length > 0) {
              setInspectionFindings((prev) => mergeInspectionFindings(prev, nextFindings));
              onNotify(`Đã đưa ${nextFindings.length} kết quả kiểm tra vào việc đang mở!`);
            } else {
              onNotify(`Đã gắn ${matIds.length} vật tư gợi ý vào việc sửa chữa!`);
            }
          }}
          onClose={() => setShowTroubleshooter(false)}
          onNotify={onNotify}
        />
      )}

      {/* Modal chọn vật tư từ bảng giá */}
      {showMatPicker && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="flex max-h-[85vh] w-full max-w-md flex-col rounded-t-3xl bg-white p-4 shadow-2xl sm:rounded-3xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Chọn vật tư từ bảng giá</h3>
              <button
                type="button"
                onClick={() => setShowMatPicker(false)}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="relative mt-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={matSearch}
                onChange={(e) => setMatSearch(e.target.value)}
                placeholder="Tìm tên lõi, van, phụ kiện..."
                className="h-11 w-full rounded-xl border border-slate-300 pl-9 pr-3 text-sm"
              />
            </div>
            <div className="mt-3 flex-1 space-y-1.5 overflow-y-auto pb-2">
              {filteredMaterials.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => addMaterialItem(m)}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-left active:bg-sky-50"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-slate-900">{m.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {MATERIAL_GROUP_LABELS[m.group]} • Nhập {formatMoney(m.importPrice)} • TK{' '}
                      {formatMoney(m.refPrice)}
                    </div>
                  </div>
                  <span className="ml-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-600 text-white">
                    <Plus className="h-4 w-4" />
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowMatPicker(false)}
              className="mt-2 h-12 w-full rounded-xl bg-slate-900 text-sm font-bold text-white"
            >
              Xong ({items.length} món đã chọn)
            </button>
          </div>
        </div>
      )}

      {/* Hộp thoại hỏi nhanh SĐT & Vai trò sau khi chốt "Đã xong" */}
      {postDonePrompt && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2.5 text-emerald-700">
              <Check className="h-6 w-6 shrink-0" />
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Việc đã xong! Bổ sung nhanh cho {postDonePrompt.contactName}
                </h3>
                <p className="text-xs text-slate-500">Giúp lần nhắc sau nhanh hơn (có thể bỏ qua)</p>
              </div>
            </div>

            {postDonePrompt.needPhone && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Số điện thoại khách (chưa lưu)
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={postDonePrompt.phoneValue}
                  onChange={(e) =>
                    setPostDonePrompt((p) => (p ? { ...p, phoneValue: e.target.value } : null))
                  }
                  placeholder="Nhập SĐT 10 số..."
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-base font-bold"
                />
              </div>
            )}

            {postDonePrompt.needRole && (
              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">
                  Khách này là Chủ nhà hay Khách thuê?
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setPostDonePrompt((p) => (p ? { ...p, roleValue: 'chu_nha' } : null))
                    }
                    className={`h-12 rounded-xl border text-sm font-bold ${
                      postDonePrompt.roleValue === 'chu_nha'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    Chủ nhà
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPostDonePrompt((p) => (p ? { ...p, roleValue: 'khach_thue' } : null))
                    }
                    className={`h-12 rounded-xl border text-sm font-bold ${
                      postDonePrompt.roleValue === 'khach_thue'
                        ? 'border-amber-500 bg-amber-50 text-amber-900'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    Khách thuê
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  const nextPhoto = {
                    jobId: postDonePrompt.jobId,
                    apartmentId: postDonePrompt.apartmentId,
                    machineId: postDonePrompt.machineId,
                  };
                  setPostDonePrompt(null);
                  setPostDonePhotoModal(nextPhoto);
                }}
                className="h-12 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-600"
              >
                Bỏ qua
              </button>
              <button
                type="button"
                onClick={handleSavePostDone}
                className="h-12 rounded-xl bg-emerald-600 text-sm font-extrabold text-white active:bg-emerald-700"
              >
                Lưu bổ sung
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hộp thoại "Thêm vào lịch điện thoại" ngay sau khi lưu việc trạng thái Hẹn */}
      {postScheduledModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
                <CalendarPlus className="h-6 w-6" />
              </span>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Đã lưu lịch hẹn!
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  {postScheduledModal.job.scheduledTime || '09:00'} •{' '}
                  {formatDateVN(postScheduledModal.job.scheduledDate)} •{' '}
                  {postScheduledModal.apartment?.normalizedUnitCode ||
                    postScheduledModal.apartment?.unitCode ||
                    postScheduledModal.apartment?.project}{' '}
                  ({postScheduledModal.contact?.name || 'Khách'})
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  const ev = buildCalendarEventFromJob({
                    job: postScheduledModal.job,
                    apartment: postScheduledModal.apartment,
                    contact: postScheduledModal.contact,
                    packageName: postScheduledModal.packageName,
                    settings,
                  });
                  launchAddToCalendar(ev);
                  onNotify('Đang mở Google Calendar để lưu lịch hẹn...');
                }}
                className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white shadow-sm active:bg-sky-700"
              >
                <CalendarPlus className="h-5 w-5" />
                Thêm vào lịch điện thoại
              </button>

              <button
                type="button"
                onClick={() => {
                  setPostScheduledModal(null);
                  onDone();
                }}
                className="h-11 w-full rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700"
              >
                Xong, quay lại
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Màn hình Chụp ảnh hiện trạng sau khi chuyển việc sang "Đã xong" (bỏ qua được) */}
      {postDonePhotoModal && (
        <PhotoCaptureModal
          apartmentId={postDonePhotoModal.apartmentId}
          jobId={postDonePhotoModal.jobId}
          machineId={postDonePhotoModal.machineId}
          title="Chụp ảnh hiện trạng"
          subtitle="Chụp ảnh Trước/Sau/Lõi cũ/Tem máy để gửi khách qua Zalo hoặc lưu hồ sơ (có thể Bỏ qua)."
          showSkip={true}
          onClose={() => {
            setPostDonePhotoModal(null);
            onDone(
              lastSavedDoneJobRef.current
                ? { savedDoneJob: lastSavedDoneJobRef.current }
                : undefined
            );
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
