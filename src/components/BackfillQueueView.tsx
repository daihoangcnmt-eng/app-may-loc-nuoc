import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  Boxes,
  Camera,
  Check,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  History,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  UserX,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability } from '../ai/aiActions';
import {
  runBackfillBankScreenshotAI,
  runBackfillPhotoGroupAI,
  runBackfillZaloScreenshotAI,
} from '../ai/backfillAi';
import type {
  Apartment,
  BackfillDraft,
  BackfillPhotoAttachment,
  Contact,
  ContactRole,
  CoreGroup,
  Job,
  JobPhoto,
  Machine,
  PaymentStatus,
  ServiceType,
} from '../types/models';
import {
  addIgnoredBankSender,
  applyManualServicePreset,
  BACKFILL_QUICK_SERVICE_PRESETS,
  buildDraftsFromBankTransactions,
  buildDraftsFromZaloExtractions,
  buildRealJobFromBackfillDraft,
  computeBackfillDueImpact,
  getEffectiveServiceSource,
  groupPhotosIntoBackfillDrafts,
  isBankOnlyDraft,
  isDraftReadyToSave,
  isIgnoredBankSender,
  markPossibleDuplicateDrafts,
  mergeBackfillDrafts,
  normalizeBankSenderKey,
  parseBankStatementWorkbook,
  resolveBackfillDraftItems,
  suggestApartmentFromSignals,
  summarizeBulkSaveEligibility,
  type BackfillQuickServicePreset,
  type BackfillSaveSummary,
  type BulkSaveEligibilitySummary,
  type RawPhotoForGrouping,
} from '../utils/backfillEngine';
import { normalizeUnitCode } from '../utils/unitCode';
import {
  CORE_GROUP_LABELS,
  formatDateVN,
  formatMoney,
  SERVICE_LABELS,
  todayISO,
} from '../utils/format';
import { reconcileJobStock } from '../utils/inventoryActions';
import { getLatestStockAudit, isDateBeforeAuditBaseline } from '../utils/inventoryEngine';
import { PAYMENT_STATUS_LABELS } from '../utils/paymentEngine';
import { compressImageFile, compressImageForAI } from '../utils/photoUtils';
import { getLocalDeviceId, newUUID } from '../utils/uuid';
import { normalizePhoneVN } from '../utils/zalo';

interface BackfillQueueViewProps {
  onBack: () => void;
  onOpenInventory: () => void;
  onNotify: (msg: string) => void;
}

const SERVICE_OPTIONS: ServiceType[] = [
  'thay_loi',
  'sua_chua',
  'lap_dat',
  'bao_hanh',
  'tu_van',
];
const CORE_OPTIONS: CoreGroup[] = ['loi_tho', 'cum_chuc_nang', 'loi_ro'];

function DraftPhotoThumb({ photo }: { photo: BackfillPhotoAttachment }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!photo.blob) return;
    const u = URL.createObjectURL(photo.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [photo.id, photo.blob]);

  if (!url) {
    return (
      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-400">
        <Camera className="h-4 w-4" />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={photo.fileName}
      loading="lazy"
      className="h-14 w-14 shrink-0 rounded-xl border border-slate-200 object-cover"
    />
  );
}

export function BackfillQueueView({
  onBack,
  onOpenInventory,
  onNotify,
}: BackfillQueueViewProps) {
  const drafts =
    useLiveQuery(() => db.backfillDrafts.toArray(), []) ?? [];
  const stockAudits =
    useLiveQuery(() => db.stockAudits.filter((x) => !x.deleted).toArray(), []) ?? [];
  const latestStockAudit = useMemo(() => getLatestStockAudit(stockAudits), [stockAudits]);
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines =
    useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs =
    useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const referrers =
    useLiveQuery(() => db.referrers.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const zaloInputRef = useRef<HTMLInputElement | null>(null);
  const bankFileInputRef = useRef<HTMLInputElement | null>(null);
  const bankPhotoInputRef = useRef<HTMLInputElement | null>(null);

  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [statusTab, setStatusTab] = useState<'pending' | 'skipped' | 'saved'>('pending');
  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [showIgnoredList, setShowIgnoredList] = useState(false);

  // Hộp xác nhận số lượt AI trước khi chạy theo lô
  const [aiBatchConfirm, setAiBatchConfirm] = useState<{
    kind: 'photo' | 'zalo' | 'bank_screenshot';
    estimatedCalls: number;
    description: string;
    files?: File[];
    draftIds?: string[];
  } | null>(null);

  // Modal sửa nhanh 1 nháp
  const [editingDraft, setEditingDraft] = useState<BackfillDraft | null>(null);
  const [aptSearch, setAptSearch] = useState('');

  // Form tạo căn mới ngay trong thẻ nháp
  const [creatingAptForDraftId, setCreatingAptForDraftId] = useState<string | null>(null);
  const [newAptProject, setNewAptProject] = useState('Rivana');
  const [newAptUnitCode, setNewAptUnitCode] = useState('');
  const [newAptCustomerName, setNewAptCustomerName] = useState('');
  const [newAptPhone, setNewAptPhone] = useState('');
  const [newAptRole, setNewAptRole] = useState<ContactRole>('chu_nha');
  const [newAptBrand, setNewAptBrand] = useState('');

  // Xác nhận Lưu tất cả nháp đủ thông tin cho tháng (ghi rõ X nháp lưu, Y nháp cần xem từng cái + lý do)
  const [bulkSaveConfirm, setBulkSaveConfirm] = useState<BulkSaveEligibilitySummary | null>(null);

  // Tóm tắt sau khi lưu đợt nhập bù (dueEngine impact + cảnh báo hoa hồng + gợi ý kiểm kho)
  const [lastSaveSummary, setLastSaveSummary] = useState<BackfillSaveSummary | null>(null);

  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const referrerById = useMemo(() => new Map(referrers.map((r) => [r.id, r])), [referrers]);

  // Kiểm tra trùng live với việc hiện có trong app (bao gồm cả việc vừa đồng bộ từ máy kia!)
  const checkedDrafts = useMemo(() => {
    const marked = markPossibleDuplicateDrafts({
      drafts,
      existingJobs: jobs,
      apartments,
    });
    return marked.sort((a, b) => (b.dateISO || '').localeCompare(a.dateISO || ''));
  }, [drafts, jobs, apartments]);

  const monthOptions = useMemo(() => {
    const set = new Set<string>();
    for (const d of checkedDrafts) {
      if (d.dateISO && d.dateISO.length >= 7) set.add(d.dateISO.slice(0, 7));
    }
    return Array.from(set).sort().reverse();
  }, [checkedDrafts]);

  const filteredDrafts = useMemo(() => {
    return checkedDrafts.filter((d) => {
      if (d.status !== statusTab) return false;
      if (monthFilter !== 'all') {
        if (!d.dateISO || !d.dateISO.startsWith(monthFilter)) return false;
      }
      return true;
    });
  }, [checkedDrafts, statusTab, monthFilter]);

  const bulkEligibility = useMemo(
    () => summarizeBulkSaveEligibility(filteredDrafts),
    [filteredDrafts]
  );

  const counts = useMemo(() => {
    let pending = 0;
    let skipped = 0;
    let saved = 0;
    let photoUnanalyzed = 0;
    for (const d of checkedDrafts) {
      if (d.status === 'pending') {
        pending++;
        if (d.sources.includes('photo') && d.photos.length > 0 && !d.aiPhotoAnalyzed) {
          photoUnanalyzed++;
        }
      } else if (d.status === 'skipped') skipped++;
      else if (d.status === 'saved') saved++;
    }
    return { pending, skipped, saved, photoUnanalyzed };
  }, [checkedDrafts]);

  const aiAvail = getAiAvailability(settings);

  // Hợp nhất nháp mới vào hàng chờ cục bộ + chạy tự động ghép 3 nguồn & chống trùng
  async function ingestAndMergeDrafts(incoming: BackfillDraft[], summaryPrefix: string) {
    const existing = await db.backfillDrafts.toArray();
    const combined = mergeBackfillDrafts([...existing, ...incoming]);
    const marked = markPossibleDuplicateDrafts({
      drafts: combined,
      existingJobs: jobs,
      apartments,
    });
    await db.transaction('rw', db.backfillDrafts, async () => {
      await db.backfillDrafts.clear();
      if (marked.length > 0) {
        await db.backfillDrafts.bulkPut(marked);
      }
    });
    const dupCnt = marked.filter((d) => d.possibleDuplicate && d.status !== 'saved').length;
    onNotify(
      `${summaryPrefix} • Hàng chờ có ${marked.filter((d) => d.status === 'pending').length} nháp chờ duyệt${dupCnt > 0 ? ` (${dupCnt} nháp nghi trùng đã tạm Bỏ)` : ''}.`
    );
  }

  // =========================================================================
  // 1. NGUỒN ẢNH ĐIỆN THOẠI (ĐỌC EXIF TRÊN MÁY, KHÔNG CẦN AI)
  // =========================================================================
  async function handleSelectPhonePhotos(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusyLabel(`Đang đọc EXIF & nén ${files.length} ảnh trên máy...`);
    try {
      const prepared: RawPhotoForGrouping[] = [];
      let uncertainCount = 0;
      const { readPhotoTimestampFromFile } = await import('../utils/exifReader');
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const ts = await readPhotoTimestampFromFile(f);
        if (ts.dateUncertain) uncertainCount++;
        const compressed = await compressImageFile(f, {
          maxLongEdge: 1280,
          quality: 0.7,
          targetBytes: 280 * 1024,
        });
        prepared.push({
          id: newUUID(),
          fileName: f.name,
          dateISO: ts.dateISO,
          timeHHmm: ts.timeHHmm,
          takenAtISO: ts.takenAtISO,
          epochMs: ts.epochMs,
          dateUncertain: ts.dateUncertain,
          blob: compressed.blob,
          mimeType: compressed.mimeType,
          sizeBytes: compressed.sizeBytes,
          width: compressed.width,
          height: compressed.height,
        });
      }
      const grouped = groupPhotosIntoBackfillDrafts(prepared);
      await ingestAndMergeDrafts(
        grouped,
        `Đã nạp ${prepared.length} ảnh → gom thành ${grouped.length} nháp${uncertainCount > 0 ? ` (${uncertainCount} ảnh mất EXIF)` : ''}`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi đọc ảnh điện thoại.');
    } finally {
      setBusyLabel(null);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  }

  // =========================================================================
  // 2. NGUỒN ZALO (HỎI XÁC NHẬN SỐ LƯỢT AI TRƯỚC KHI CHẠY LÔ)
  // =========================================================================
  function handlePickZaloScreenshots(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Cần khóa API Gemini và kết nối mạng để đọc ảnh Zalo.');
      if (zaloInputRef.current) zaloInputRef.current.value = '';
      return;
    }
    const list = Array.from(files);
    setAiBatchConfirm({
      kind: 'zalo',
      estimatedCalls: list.length,
      description: `AI sẽ đọc ${list.length} ảnh chụp màn hình Zalo (dự kiến dùng ${list.length} lượt gọi Gemini) để trích mã căn, khách, ngày (không đoán nếu thiếu), loại việc và giá.`,
      files: list,
    });
    if (zaloInputRef.current) zaloInputRef.current.value = '';
  }

  // =========================================================================
  // 3. NGUỒN SAO KÊ NGÂN HÀNG (EXCEL/CSV TRÊN MÁY + ẢNH AI DỰ PHÒNG)
  // =========================================================================
  async function handleSelectBankFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setBusyLabel('Đang đọc file sao kê ngân hàng trên máy (không gửi AI)...');
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const parsed = parseBankStatementWorkbook(wb, XLSX, {
        ignoredSenders: settings.ignoredBankSenders ?? [],
      });
      if (parsed.headerRowIndex < 0) {
        onNotify('Không nhận diện được cột Ngày & Tiền vào trong file sao kê. Hãy kiểm tra định dạng Excel/CSV.');
        return;
      }
      if (parsed.transactions.length === 0) {
        onNotify(
          `Không tìm thấy giao dịch tiền vào mới nào (đã bỏ ${parsed.skippedOutgoingCount} dòng tiền ra, ${parsed.skippedIgnoredSenderCount} dòng Không phải khách).`
        );
        return;
      }
      const bankDrafts = buildDraftsFromBankTransactions({
        transactions: parsed.transactions,
        apartments,
        machines,
        contacts,
      });
      await ingestAndMergeDrafts(
        bankDrafts,
        `Đọc được ${parsed.transactions.length} giao dịch tiền vào (bỏ ${parsed.skippedOutgoingCount} tiền ra, ${parsed.skippedIgnoredSenderCount} đã loại trừ)`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không đọc được file sao kê.');
    } finally {
      setBusyLabel(null);
      if (bankFileInputRef.current) bankFileInputRef.current.value = '';
    }
  }

  function handlePickBankScreenshots(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Cần khóa API Gemini và Internet để đọc ảnh lịch sử ngân hàng.');
      if (bankPhotoInputRef.current) bankPhotoInputRef.current.value = '';
      return;
    }
    const list = Array.from(files);
    setAiBatchConfirm({
      kind: 'bank_screenshot',
      estimatedCalls: list.length,
      description: `Phương án dự phòng AI: đọc ${list.length} ảnh chụp màn hình lịch sử giao dịch (dự kiến ${list.length} lượt Gemini), chỉ lấy các giao dịch TIỀN VÀO.`,
      files: list,
    });
    if (bankPhotoInputRef.current) bankPhotoInputRef.current.value = '';
  }

  function requestAiPhotoBatch() {
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Cần khóa API Gemini và Internet để AI đọc ảnh.');
      return;
    }
    const targetDrafts = checkedDrafts.filter(
      (d) => d.status === 'pending' && d.sources.includes('photo') && d.photos.length > 0 && !d.aiPhotoAnalyzed
    );
    if (targetDrafts.length === 0) {
      onNotify('Không còn nháp ảnh nào chưa đọc bằng AI.');
      return;
    }
    setAiBatchConfirm({
      kind: 'photo',
      estimatedCalls: targetDrafts.length,
      description: `AI sẽ phân tích nội dung ảnh hiện trường cho ${targetDrafts.length} nháp (dự kiến ${targetDrafts.length} lượt gọi Gemini) để đọc mã căn, hãng/model máy, lõi và số bút TDS.`,
      draftIds: targetDrafts.map((d) => d.id),
    });
  }

  async function executeConfirmedAiBatch() {
    if (!aiBatchConfirm) return;
    const req = aiBatchConfirm;
    setAiBatchConfirm(null);

    try {
      if (req.kind === 'zalo' && req.files) {
        const extracted = [];
        for (let i = 0; i < req.files.length; i++) {
          setBusyLabel(`AI đang đọc ảnh Zalo ${i + 1}/${req.files.length}...`);
          const f = req.files[i];
          const aiImg = await compressImageForAI(f);
          try {
            const item = await runBackfillZaloScreenshotAI({
              image: { mimeType: aiImg.mimeType, base64Data: aiImg.base64 },
            });
            extracted.push(item);
          } catch {
            // Tiếp tục đọc ảnh kế tiếp nếu 1 ảnh lỗi
          }
        }
        if (extracted.length === 0) {
          onNotify('AI chưa trích được thông tin từ ảnh Zalo nào.');
          return;
        }
        const zaloDrafts = buildDraftsFromZaloExtractions({
          items: extracted,
          apartments,
          machines,
          contacts,
        });
        await ingestAndMergeDrafts(zaloDrafts, `AI đã đọc ${extracted.length} đoạn chat Zalo`);
      } else if (req.kind === 'bank_screenshot' && req.files) {
        const allTxs = [];
        const ignored = settings.ignoredBankSenders ?? [];
        for (let i = 0; i < req.files.length; i++) {
          setBusyLabel(`AI đang đọc ảnh sao kê ${i + 1}/${req.files.length}...`);
          const aiImg = await compressImageForAI(req.files[i]);
          try {
            const txs = await runBackfillBankScreenshotAI({
              image: { mimeType: aiImg.mimeType, base64Data: aiImg.base64 },
            });
            for (const tx of txs) {
              if (!isIgnoredBankSender(tx.senderName, ignored)) {
                allTxs.push(tx);
              }
            }
          } catch {
            // Tiếp tục ảnh sau
          }
        }
        if (allTxs.length === 0) {
          onNotify('Không tìm thấy giao dịch tiền vào mới từ ảnh sao kê.');
          return;
        }
        const bankDrafts = buildDraftsFromBankTransactions({
          transactions: allTxs,
          apartments,
          machines,
          contacts,
        });
        await ingestAndMergeDrafts(bankDrafts, `AI đọc được ${allTxs.length} giao dịch tiền vào`);
      } else if (req.kind === 'photo' && req.draftIds) {
        let analyzed = 0;
        const updatedList: BackfillDraft[] = [];
        for (let i = 0; i < req.draftIds.length; i++) {
          const d = await db.backfillDrafts.get(req.draftIds[i]);
          if (!d || d.photos.length === 0) continue;
          setBusyLabel(`AI đang đọc nội dung ảnh ${i + 1}/${req.draftIds.length}...`);
          const mediaParts = [];
          for (const p of d.photos.slice(0, 3)) {
            if (!p.blob) continue;
            const aiImg = await compressImageForAI(p.blob);
            mediaParts.push({ mimeType: aiImg.mimeType, base64Data: aiImg.base64 });
          }
          if (mediaParts.length === 0) continue;
          try {
            const info = await runBackfillPhotoGroupAI({ images: mediaParts });
            const match = suggestApartmentFromSignals({
              unitCode: info.unitCode || d.unitCode,
              freeText: `${info.unitCode || ''} ${info.note || ''}`,
              apartments,
              machines,
              contacts,
            });
            const canUseAiServiceTypes =
              d.serviceTypeSource !== 'manual' &&
              Boolean(info.serviceTypes && info.serviceTypes.length > 0);
            const nextDraft: BackfillDraft = {
              ...d,
              matchedApartmentId: d.matchedApartmentId || match.apartment?.id,
              matchedMachineId: d.matchedMachineId || match.machine?.id,
              matchedContactId: d.matchedContactId || match.contact?.id,
              project: d.project || match.apartment?.project,
              unitCode: d.unitCode || info.unitCode || match.apartment?.normalizedUnitCode,
              normalizedUnitCode:
                d.normalizedUnitCode ||
                match.apartment?.normalizedUnitCode ||
                (info.unitCode ? normalizeUnitCode(info.unitCode) : undefined),
              machineBrand: d.machineBrand || info.machineBrand,
              machineModel: d.machineModel || info.machineModel,
              serviceTypes: canUseAiServiceTypes ? info.serviceTypes! : d.serviceTypes,
              serviceTypeSource: canUseAiServiceTypes
                ? 'ai'
                : getEffectiveServiceSource(d),
              coreGroupsReplaced:
                canUseAiServiceTypes && info.coreGroups && info.coreGroups.length > 0
                  ? info.coreGroups
                  : d.coreGroupsReplaced,
              tdsFeed: d.tdsFeed ?? info.tdsFeed,
              tdsAfterRo: d.tdsAfterRo ?? info.tdsAfterRo,
              tdsAfterFunctional: d.tdsAfterFunctional ?? info.tdsAfterFunctional,
              notes: [d.notes, info.note].filter(Boolean).join(' • ') || undefined,
              aiPhotoAnalyzed: true,
              updatedAt: new Date().toISOString(),
            };
            updatedList.push(nextDraft);
            analyzed++;
          } catch {
            // Tiếp tục nháp kế tiếp
          }
        }
        if (updatedList.length > 0) {
          await db.backfillDrafts.bulkPut(updatedList);
          // Ghép lại lần nữa sau khi AI đọc ra thêm mã căn!
          const allNow = await db.backfillDrafts.toArray();
          const reMerged = markPossibleDuplicateDrafts({
            drafts: mergeBackfillDrafts(allNow),
            existingJobs: jobs,
            apartments,
          });
          await db.transaction('rw', db.backfillDrafts, async () => {
            await db.backfillDrafts.clear();
            await db.backfillDrafts.bulkPut(reMerged);
          });
        }
        onNotify(`AI đã phân tích xong ${analyzed} nháp ảnh và tự ghép lại theo mã căn!`);
      }
    } finally {
      setBusyLabel(null);
    }
  }

  // =========================================================================
  // 4. ĐÁNH DẤU "KHÔNG PHẢI KHÁCH" (NHỚ NGƯỜI CHUYỂN CHO LẦN SAU)
  // =========================================================================
  async function handleMarkNotCustomer(draft: BackfillDraft) {
    const sender = draft.bankTransaction?.senderName || draft.customerName || draft.bankTransaction?.content?.slice(0, 30);
    if (!sender) {
      await db.backfillDrafts.update(draft.id, { status: 'skipped', updatedAt: new Date().toISOString() });
      return;
    }
    const nextIgnored = addIgnoredBankSender(settings.ignoredBankSenders, sender);
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      ignoredBankSenders: nextIgnored,
    });

    // Chuyển tất cả nháp ngân hàng cùng người chuyển sang Đã bỏ
    const senderKey = normalizeBankSenderKey(sender);
    const nowISO = new Date().toISOString();
    const toSkip = drafts.filter(
      (d) =>
        d.status === 'pending' &&
        (d.id === draft.id ||
          normalizeBankSenderKey(d.bankTransaction?.senderName) === senderKey)
    );
    if (toSkip.length > 0) {
      await db.backfillDrafts.bulkPut(
        toSkip.map((d) => ({ ...d, status: 'skipped' as const, updatedAt: nowISO }))
      );
    }
    onNotify(`Đã nhớ "${sender}" là Không phải khách (lần sau tự bỏ qua).`);
  }

  async function handleRemoveIgnoredSender(sender: string) {
    const next = (settings.ignoredBankSenders ?? []).filter((s) => s !== sender);
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      ignoredBankSenders: next,
    });
    onNotify(`Đã gỡ "${sender}" khỏi danh sách loại trừ.`);
  }

  // =========================================================================
  // 5. TẠO CĂN MỚI NGAY TRONG THẺ NHÁP (CÓ KIỂM TRA TRÙNG MÃ CĂN)
  // =========================================================================
  function openCreateApartmentInline(draft: BackfillDraft) {
    setCreatingAptForDraftId(draft.id);
    setNewAptProject(draft.project || 'Rivana');
    setNewAptUnitCode(draft.unitCode || '');
    setNewAptCustomerName(draft.customerName || '');
    setNewAptPhone(draft.customerPhone || '');
    setNewAptRole(draft.customerRole || 'chu_nha');
    setNewAptBrand(draft.machineBrand || '');
  }

  async function handleConfirmCreateApartmentInline(draft: BackfillDraft) {
    const unitTrim = newAptUnitCode.trim();
    const projTrim = newAptProject.trim() || 'Nhà riêng / Khác';
    if (!unitTrim) {
      onNotify('Hãy nhập mã căn hộ (hoặc địa chỉ ngắn).');
      return;
    }
    const normCode = normalizeUnitCode(unitTrim);
    const existingDup = apartments.find(
      (a) =>
        (normCode && a.normalizedUnitCode === normCode) ||
        (a.project.toLowerCase() === projTrim.toLowerCase() &&
          a.unitCode.trim().toLowerCase() === unitTrim.toLowerCase())
    );
    if (existingDup) {
      // Nếu đã có căn trùng mã -> gắn luôn vào căn có sẵn thay vì nhân đôi!
      const mac = machines.find((m) => m.apartmentId === existingDup.id);
      const ctId = existingDup.currentTenantContactId || existingDup.ownerContactId;
      await db.backfillDrafts.update(draft.id, {
        matchedApartmentId: existingDup.id,
        matchedMachineId: mac?.id,
        matchedContactId: ctId,
        project: existingDup.project,
        unitCode: existingDup.normalizedUnitCode || existingDup.unitCode,
        normalizedUnitCode: existingDup.normalizedUnitCode,
        updatedAt: new Date().toISOString(),
      });
      setCreatingAptForDraftId(null);
      onNotify(`Căn "${existingDup.normalizedUnitCode || existingDup.unitCode}" đã có sẵn — đã tự gắn vào nháp!`);
      return;
    }

    const nowISO = new Date().toISOString();
    const deviceId = getLocalDeviceId();
    const ctId = newUUID();
    const aptId = newUUID();
    const macId = newUUID();

    const newContact: Contact = {
      id: ctId,
      name: newAptCustomerName.trim() || `Khách ${normCode || unitTrim}`,
      phone: normalizePhoneVN(newAptPhone) || undefined,
      source: 'khac',
      role: newAptRole,
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    };

    const newApartment: Apartment = {
      id: aptId,
      project: projTrim,
      unitCode: unitTrim,
      normalizedUnitCode: normCode || unitTrim.toUpperCase(),
      detailAddress: `${normCode || unitTrim} ${projTrim}`.trim(),
      ownerContactId: newAptRole === 'chu_nha' ? ctId : undefined,
      currentTenantContactId: newAptRole === 'khach_thue' ? ctId : undefined,
      occupancyHistory: [
        {
          contactId: ctId,
          role: newAptRole,
          fromDate: draft.dateISO || todayISO(),
          isCurrent: true,
        },
      ],
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    };

    const newMachine: Machine = {
      id: macId,
      apartmentId: aptId,
      brand: newAptBrand.trim() || 'Chưa rõ hãng',
      model: draft.machineModel || '',
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    };

    await db.transaction('rw', [db.contacts, db.apartments, db.machines, db.backfillDrafts], async () => {
      await db.contacts.put(newContact);
      await db.apartments.put(newApartment);
      await db.machines.put(newMachine);
      await db.backfillDrafts.update(draft.id, {
        matchedApartmentId: aptId,
        matchedMachineId: macId,
        matchedContactId: ctId,
        project: newApartment.project,
        unitCode: newApartment.normalizedUnitCode,
        normalizedUnitCode: newApartment.normalizedUnitCode,
        customerName: newContact.name,
        customerPhone: newContact.phone,
        customerRole: newAptRole,
        updatedAt: nowISO,
      });
    });

    setCreatingAptForDraftId(null);
    onNotify(`Đã tạo căn mới ${newApartment.normalizedUnitCode} và gắn vào nháp!`);
  }

  // =========================================================================
  // 6. LƯU 1 NHÁP HOẶC LƯU TẤT CẢ NHÁP ĐỦ THÔNG TIN THÀNH VIỆC THẬT
  // =========================================================================
  async function saveDraftsToRealJobs(targetDrafts: BackfillDraft[]) {
    if (targetDrafts.length === 0) return;
    setBusyLabel(`Đang lưu ${targetDrafts.length} việc nhập bù...`);
    try {
      const nowISO = new Date().toISOString();
      const today = todayISO();
      const deviceId = getLocalDeviceId();

      // Đọc bản mới nhất từ DB để kiểm tra trùng kể cả dữ liệu mới đồng bộ từ máy kia!
      const [latestJobs, latestApts, latestMachines, latestContacts] = await Promise.all([
        db.jobs.filter((x) => !x.deleted).toArray(),
        db.apartments.filter((x) => !x.deleted).toArray(),
        db.machines.filter((x) => !x.deleted).toArray(),
        db.contacts.filter((x) => !x.deleted).toArray(),
      ]);

      const latestAptMap = new Map(latestApts.map((a) => [a.id, a]));
      const latestCtMap = new Map(latestContacts.map((c) => [c.id, c]));

      const createdJobs: Job[] = [];
      const createdPhotos: JobPhoto[] = [];
      const createdMachines: Machine[] = [];
      const updatedDrafts: BackfillDraft[] = [];
      let referrerWarningCount = 0;
      let deductedInventoryCount = 0;
      let skippedLateDupCount = 0;

      for (const rawDraft of targetDrafts) {
        if (!isDraftReadyToSave(rawDraft)) continue;
        const apt = rawDraft.matchedApartmentId
          ? latestAptMap.get(rawDraft.matchedApartmentId)
          : undefined;
        if (!apt) continue;

        // Kiểm tra trùng lần cuối với dữ liệu thật hiện tại (chống trùng 2 máy)
        const dupCheck = markPossibleDuplicateDrafts({
          drafts: [rawDraft],
          existingJobs: [...latestJobs, ...createdJobs],
          apartments: latestApts,
        })[0];
        if (dupCheck.possibleDuplicate && !rawDraft.possibleDuplicate) {
          skippedLateDupCount++;
          updatedDrafts.push(dupCheck);
          continue;
        }

        // Đảm bảo căn có ít nhất 1 máy để dueEngine tính lại hạn lõi
        let mac =
          (rawDraft.matchedMachineId
            ? latestMachines.find((m) => m.id === rawDraft.matchedMachineId)
            : undefined) ??
          latestMachines.find((m) => m.apartmentId === apt.id) ??
          createdMachines.find((m) => m.apartmentId === apt.id);

        if (!mac) {
          mac = {
            id: newUUID(),
            apartmentId: apt.id,
            brand: rawDraft.machineBrand || 'Chưa rõ hãng',
            model: rawDraft.machineModel || '',
            createdAt: nowISO,
            updatedAt: nowISO,
            deviceId,
            deleted: false,
          };
          createdMachines.push(mac);
        }

        const ctId =
          rawDraft.matchedContactId || apt.currentTenantContactId || apt.ownerContactId;
        const ct = ctId ? latestCtMap.get(ctId) : undefined;

        const { job, hasReferrerWarning } = buildRealJobFromBackfillDraft({
          draft: rawDraft,
          apartment: apt,
          machine: mac,
          contact: ct,
          materials,
          referrers,
          settings,
          deviceId,
          nowISO,
        });

        createdJobs.push(job);
        if (hasReferrerWarning) referrerWarningCount++;

        // Đính kèm tối đa 2 ảnh/việc (đã nén <= 300KB)
        if (rawDraft.attachPhotos && rawDraft.photos.length > 0) {
          for (const ph of rawDraft.photos.slice(0, 2)) {
            if (!ph.blob) continue;
            createdPhotos.push({
              id: newUUID(),
              jobId: job.id,
              machineId: mac.id,
              apartmentId: apt.id,
              category: ph.category ?? 'khac',
              blob: ph.blob,
              driveUploaded: false,
              mimeType: ph.mimeType || 'image/jpeg',
              sizeBytes: ph.blob.size,
              width: ph.width,
              height: ph.height,
              takenAt: ph.takenAtISO || `${job.executionDate}T09:00:00`,
              note: 'Ảnh nhập bù việc cũ',
              updatedAt: nowISO,
              deviceId,
              deleted: false,
            });
          }
        }

        updatedDrafts.push({
          ...rawDraft,
          status: 'saved',
          savedJobId: job.id,
          updatedAt: nowISO,
        });
      }

      if (createdJobs.length > 0) {
        await db.transaction('rw', [db.machines, db.jobs, db.jobPhotos, db.backfillDrafts], async () => {
          if (createdMachines.length > 0) await db.machines.bulkPut(createdMachines);
          await db.jobs.bulkPut(createdJobs);
          if (createdPhotos.length > 0) await db.jobPhotos.bulkPut(createdPhotos);
          if (updatedDrafts.length > 0) await db.backfillDrafts.bulkPut(updatedDrafts);
        });

        // Chỉ trừ kho cho những việc người dùng CHỦ ĐỘNG bật công tắc "Trừ kho"
        // (nếu ngày việc < mốc kiểm kho gần nhất thì reconcileJobStock tự bỏ qua không đổi tồn)
        for (const job of createdJobs) {
          if (job.inventoryTracked) {
            const res = await reconcileJobStock({ job });
            if (!res.blockedByAuditBaseline) {
              deductedInventoryCount++;
            }
          }
        }
      } else if (updatedDrafts.length > 0) {
        await db.backfillDrafts.bulkPut(updatedDrafts);
      }

      // Tính tóm tắt dueEngine: bao nhiêu căn đổi hạn, bao nhiêu căn hiện giờ đã quá hạn
      const dueImpact = computeBackfillDueImpact({
        machines: [...latestMachines, ...createdMachines],
        jobsBefore: latestJobs,
        addedJobs: createdJobs,
        settings,
        todayISO: today,
      });

      setLastSaveSummary({
        savedCount: createdJobs.length,
        apartmentsDueChangedCount: dueImpact.apartmentsDueChangedCount,
        apartmentsNowOverdueCount: dueImpact.apartmentsNowOverdueCount,
        referrerWarningCount,
        deductedInventoryCount,
      });

      onNotify(
        `Đã lưu ${createdJobs.length} việc nhập bù!${skippedLateDupCount > 0 ? ` (${skippedLateDupCount} nháp mới phát hiện trùng từ máy kia đã tự bỏ qua)` : ''}`
      );
    } finally {
      setBusyLabel(null);
      setBulkSaveConfirm(null);
    }
  }

  async function handleQuickSelectServicePreset(
    draft: BackfillDraft,
    preset: BackfillQuickServicePreset
  ) {
    const updated = applyManualServicePreset({
      draft,
      preset,
      materials,
      settings,
    });
    await db.backfillDrafts.put(updated);
  }

  async function handleConfirmAiServiceType(draft: BackfillDraft) {
    const autoItems = resolveBackfillDraftItems({ draft, materials, settings });
    await db.backfillDrafts.put({
      ...draft,
      serviceTypeSource: 'manual',
      items: draft.items.length > 0 ? draft.items : autoItems,
      updatedAt: new Date().toISOString(),
    });
    onNotify('Đã xác nhận loại việc.');
  }

  async function handleSaveEditedDraft() {
    if (!editingDraft) return;
    // Chỉ điền vật tư mặc định 6B.2 sau khi loại việc đã được chọn
    const autoItems = resolveBackfillDraftItems({
      draft: editingDraft,
      materials,
      settings,
    });
    const toPut: BackfillDraft = {
      ...editingDraft,
      serviceTypeSource:
        editingDraft.serviceTypes.length > 0
          ? editingDraft.serviceTypeSource === 'ai'
            ? 'manual'
            : editingDraft.serviceTypeSource || 'manual'
          : 'empty',
      items: editingDraft.items.length > 0 ? editingDraft.items : autoItems,
      updatedAt: new Date().toISOString(),
    };
    await db.backfillDrafts.put(toPut);
    setEditingDraft(null);
    onNotify('Đã cập nhật thẻ nháp.');
  }

  async function handleClearCompletedOrAll(scope: 'saved' | 'all') {
    const ok = window.confirm(
      scope === 'saved'
        ? 'Xóa các nháp đã lưu khỏi hàng chờ? (Các việc thật đã lưu vẫn giữ nguyên 100%)'
        : 'Xóa toàn bộ hàng chờ nháp trên máy này? (Không ảnh hưởng các việc thật đã lưu)'
    );
    if (!ok) return;
    if (scope === 'all') {
      await db.backfillDrafts.clear();
      onNotify('Đã dọn sạch hàng chờ nhập bù.');
    } else {
      const savedIds = drafts.filter((d) => d.status === 'saved').map((d) => d.id);
      await db.backfillDrafts.bulkDelete(savedIds);
      onNotify(`Đã dọn ${savedIds.length} nháp đã lưu.`);
    }
  }

  const editingAptCandidates = useMemo(() => {
    const q = aptSearch.trim().toLowerCase();
    const list = apartments.filter((a) => {
      if (!q) return true;
      const ct = contactById.get(a.currentTenantContactId || a.ownerContactId || '');
      return (
        (a.normalizedUnitCode || '').toLowerCase().includes(q) ||
        (a.unitCode || '').toLowerCase().includes(q) ||
        (a.project || '').toLowerCase().includes(q) ||
        (ct?.name || '').toLowerCase().includes(q)
      );
    });
    return list.slice(0, 15);
  }, [apartments, contactById, aptSearch]);

  return (
    <div className="space-y-4 pb-8">
      {/* Thanh tiêu đề */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>
        <div className="flex items-center gap-1.5">
          {counts.saved > 0 && (
            <button
              type="button"
              onClick={() => void handleClearCompletedOrAll('saved')}
              className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-[11px] font-bold text-slate-600"
            >
              Dọn đã lưu
            </button>
          )}
          {drafts.length > 0 && (
            <button
              type="button"
              onClick={() => void handleClearCompletedOrAll('all')}
              className="flex h-9 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-bold text-rose-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Xóa hàng chờ
            </button>
          )}
        </div>
      </div>

      {/* Thẻ tóm tắt sau khi lưu 1 đợt nhập bù */}
      {lastSaveSummary && (
        <section className="rounded-3xl border border-emerald-300 bg-emerald-50 p-4 shadow-xs space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-950">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              Đã lưu xong {lastSaveSummary.savedCount} việc nhập bù!
            </div>
            <button
              type="button"
              onClick={() => setLastSaveSummary(null)}
              className="rounded-full bg-white/80 p-1 text-emerald-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-2xl bg-white/90 p-2.5">
              <div className="text-slate-500">Căn đổi hạn thay lõi</div>
              <div className="text-lg font-black text-sky-700">
                {lastSaveSummary.apartmentsDueChangedCount} căn
              </div>
            </div>
            <div className="rounded-2xl bg-white/90 p-2.5">
              <div className="text-slate-500">Căn hiện đã quá hạn</div>
              <div className="text-lg font-black text-rose-600">
                {lastSaveSummary.apartmentsNowOverdueCount} căn
              </div>
            </div>
          </div>
          {lastSaveSummary.referrerWarningCount > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
              Lưu ý hoa hồng: Có {lastSaveSummary.referrerWarningCount} việc nhập bù gắn Người giới thiệu — hãy kiểm tra lại trong mục Người giới thiệu trước khi đối soát!
            </div>
          )}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs">
            <span className="font-semibold text-slate-700">
              Mặc định không trừ kho ({lastSaveSummary.deductedInventoryCount} việc chọn trừ kho). Gợi ý kiểm kê lại kho thực tế sau khi nhập bù!
            </span>
            <button
              type="button"
              onClick={onOpenInventory}
              className="flex h-9 shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white"
            >
              <Boxes className="h-3.5 w-3.5" />
              Kiểm kho
            </button>
          </div>
        </section>
      )}

      {/* Khối nạp 3 nguồn dữ liệu */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div>
          <h2 className="text-base font-extrabold text-slate-900">
            Nạp dữ liệu vào Hàng chờ Nhập bù
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Nháp chỉ lưu trên máy này (chưa đồng bộ). Ghép tự động 3 nguồn theo cùng căn / số tiền (lệch ≤ 3 ngày). Bấm Lưu mới tạo việc thật.
          </p>
        </div>

        {/* Hidden file inputs */}
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => void handleSelectPhonePhotos(e.target.files)}
        />
        <input
          ref={zaloInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => handlePickZaloScreenshots(e.target.files)}
        />
        <input
          ref={bankFileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={(e) => void handleSelectBankFile(e.target.files)}
        />
        <input
          ref={bankPhotoInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => handlePickBankScreenshots(e.target.files)}
        />

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => photoInputRef.current?.click()}
            className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-sky-200 bg-sky-50 px-2 py-3 text-center text-sky-900 active:bg-sky-100 disabled:opacity-50"
          >
            <Camera className="h-6 w-6 text-sky-600" />
            <span className="text-xs font-extrabold leading-tight">📷 Ảnh máy</span>
            <span className="text-[10px] text-sky-700">Đọc EXIF offline</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => zaloInputRef.current?.click()}
            className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-violet-200 bg-violet-50 px-2 py-3 text-center text-violet-900 active:bg-violet-100 disabled:opacity-50"
          >
            <MessageSquare className="h-6 w-6 text-violet-600" />
            <span className="text-xs font-extrabold leading-tight">💬 Ảnh Zalo</span>
            <span className="text-[10px] text-violet-700">AI đọc lô 6A</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => bankFileInputRef.current?.click()}
            className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-2 py-3 text-center text-emerald-900 active:bg-emerald-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-6 w-6 text-emerald-600" />
            <span className="text-xs font-extrabold leading-tight">💳 Sao kê</span>
            <span className="text-[10px] text-emerald-700">Excel/CSV offline</span>
          </button>
        </div>

        {/* Nút tùy chọn phụ: AI đọc ảnh hiện trường + Ảnh sao kê dự phòng + Danh sách Không phải khách */}
        <div className="flex flex-wrap gap-2 pt-1">
          {counts.photoUnanalyzed > 0 && (
            <button
              type="button"
              disabled={Boolean(busyLabel)}
              onClick={requestAiPhotoBatch}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-violet-600 px-3 text-xs font-extrabold text-white active:bg-violet-700 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI đọc nội dung ảnh ({counts.photoUnanalyzed} nháp)
            </button>
          )}
          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => bankPhotoInputRef.current?.click()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 active:bg-slate-100"
          >
            <CreditCard className="h-3.5 w-3.5" />
            Đọc ảnh lịch sử CK (AI dự phòng)
          </button>
          {(settings.ignoredBankSenders?.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => setShowIgnoredList((v) => !v)}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-600"
            >
              <UserX className="h-3.5 w-3.5" />
              Đã loại trừ ({settings.ignoredBankSenders!.length})
            </button>
          )}
        </div>

        {showIgnoredList && (settings.ignoredBankSenders?.length ?? 0) > 0 && (
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="text-xs font-extrabold text-slate-700">
              Người chuyển "Không phải khách" (tự bỏ qua khi nhập sao kê):
            </div>
            <div className="flex flex-wrap gap-1.5">
              {settings.ignoredBankSenders!.map((s) => (
                <span
                  key={s}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
                >
                  {s}
                  <button
                    type="button"
                    onClick={() => void handleRemoveIgnoredSender(s)}
                    className="text-rose-600"
                    aria-label={`Gỡ ${s}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        {busyLabel && (
          <div className="flex items-center gap-2 rounded-2xl bg-sky-50 px-3 py-2.5 text-xs font-bold text-sky-900">
            <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
            <span>{busyLabel}</span>
          </div>
        )}
      </section>

      {/* Thanh lọc trạng thái + lọc tháng + nút Lưu tất cả nháp đủ thông tin */}
      <section className="space-y-2.5">
        <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-200/80 p-1 text-xs font-extrabold">
          <button
            type="button"
            onClick={() => setStatusTab('pending')}
            className={`h-9 rounded-xl transition ${
              statusTab === 'pending' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            Chờ duyệt ({counts.pending})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('skipped')}
            className={`h-9 rounded-xl transition ${
              statusTab === 'skipped' ? 'bg-white text-amber-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            Trùng / Bỏ ({counts.skipped})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('saved')}
            className={`h-9 rounded-xl transition ${
              statusTab === 'saved' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            Đã lưu ({counts.saved})
          </button>
        </div>

        {/* Lọc theo tháng */}
        {monthOptions.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setMonthFilter('all')}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
                monthFilter === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
            >
              Tất cả tháng
            </button>
            {monthOptions.map((mk) => (
              <button
                key={mk}
                type="button"
                onClick={() => setMonthFilter(mk)}
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
                  monthFilter === mk
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                T{Number(mk.slice(5, 7))}/{mk.slice(0, 4)}
              </button>
            ))}
          </div>
        )}

        {/* Nút Lưu tất cả nháp đủ thông tin (siết chặt theo Vá 6C.2) */}
        {statusTab === 'pending' && filteredDrafts.length > 0 && (
          <div className="space-y-1">
            <button
              type="button"
              disabled={Boolean(busyLabel) || bulkEligibility.eligible.length === 0}
              onClick={() => setBulkSaveConfirm(bulkEligibility)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-sm font-extrabold text-white shadow-xs active:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu tất cả nháp đủ thông tin ({bulkEligibility.eligible.length} việc)
            </button>
            {bulkEligibility.needManualReview.length > 0 && (
              <div className="px-1 text-[11px] font-semibold text-slate-500">
                Còn {bulkEligibility.needManualReview.length} nháp cần xem từng cái:{' '}
                {bulkEligibility.reasonLines.join(' • ')}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Danh sách thẻ nháp duyệt nhanh */}
      {filteredDrafts.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-2">
          <History className="mx-auto h-9 w-9 text-slate-300" />
          <div className="text-sm font-bold text-slate-700">
            {statusTab === 'pending'
              ? 'Chưa có nháp nào đang chờ duyệt'
              : statusTab === 'skipped'
                ? 'Không có nháp trùng hoặc đã bỏ'
                : 'Chưa có nháp nào được lưu'}
          </div>
          <p className="text-xs text-slate-500">
            Hãy chọn Ảnh điện thoại, Ảnh chụp Zalo hoặc File sao kê ngân hàng ở phía trên để bắt đầu nhập bù.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredDrafts.map((draft) => {
            const matchedApt = draft.matchedApartmentId
              ? aptById.get(draft.matchedApartmentId)
              : undefined;
            const ready = isDraftReadyToSave(draft);
            const autoItems = resolveBackfillDraftItems({ draft, materials, settings });
            const effectiveItems = draft.items.length > 0 ? draft.items : autoItems;
            const effectiveRefId =
              draft.referrerId || matchedApt?.defaultReferrerId;
            const refObj = effectiveRefId ? referrerById.get(effectiveRefId) : undefined;

            return (
              <div
                key={draft.id}
                className={`rounded-3xl border bg-white p-4 shadow-xs space-y-2.5 ${
                  draft.possibleDuplicate
                    ? 'border-amber-300 bg-amber-50/30'
                    : ready
                      ? 'border-emerald-200'
                      : 'border-slate-200'
                }`}
              >
                {/* Hàng 1: Nguồn (📷 💬 💳) + Ngày + Cờ không chắc */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-extrabold text-slate-800">
                      {draft.sources.includes('photo') && '📷'}
                      {draft.sources.includes('zalo') && '💬'}
                      {draft.sources.includes('bank') && '💳'}
                    </span>
                    <span className="text-sm font-black text-slate-900">
                      {draft.dateISO ? formatDateVN(draft.dateISO) : 'Chưa rõ ngày'}
                    </span>
                    {draft.dateUncertain && (
                      <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                        Ngày không chắc
                      </span>
                    )}
                  </div>
                  <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-800 border border-sky-200">
                    Nhập bù
                  </span>
                </div>

                {/* Cảnh báo nghi trùng */}
                {draft.possibleDuplicate && (
                  <div className="flex items-start gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <span>{draft.duplicateReason || 'Có thể đã nhập trước đó (mặc định Bỏ)'}</span>
                  </div>
                )}

                {/* Thông tin căn hộ + nút Tạo căn mới ngay trong thẻ */}
                <div className="rounded-2xl bg-slate-50 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      {matchedApt ? (
                        <div className="text-sm font-black text-sky-800">
                          {matchedApt.normalizedUnitCode || matchedApt.unitCode}{' '}
                          <span className="font-semibold text-slate-600">
                            • {matchedApt.project}
                          </span>
                        </div>
                      ) : (
                        <div className="text-xs font-extrabold text-rose-700">
                          Chưa khớp căn trong app
                          {draft.unitCode ? ` (gợi ý: ${draft.unitCode})` : ''}
                        </div>
                      )}
                      {draft.customerName && (
                        <div className="text-xs text-slate-600">
                          Khách: <strong>{draft.customerName}</strong>
                          {draft.customerPhone ? ` • ${draft.customerPhone}` : ''}
                        </div>
                      )}
                    </div>

                    {!matchedApt && draft.status !== 'saved' && (
                      <button
                        type="button"
                        onClick={() => openCreateApartmentInline(draft)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-2.5 text-[11px] font-extrabold text-white"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Tạo căn mới
                      </button>
                    )}
                  </div>

                  {/* Form tạo căn mới ngay trong thẻ */}
                  {creatingAptForDraftId === draft.id && (
                    <div className="mt-2 space-y-2 rounded-xl border border-sky-200 bg-white p-2.5">
                      <div className="text-xs font-extrabold text-sky-900">
                        Tạo căn hộ mới (tự kiểm tra trùng mã căn)
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="text"
                          value={newAptProject}
                          onChange={(e) => setNewAptProject(e.target.value)}
                          placeholder="Dự án (vd Rivana)"
                          className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs font-semibold"
                        />
                        <input
                          type="text"
                          value={newAptUnitCode}
                          onChange={(e) => setNewAptUnitCode(e.target.value)}
                          placeholder="Mã căn * (vd A2.23.08)"
                          className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs font-bold"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="text"
                          value={newAptCustomerName}
                          onChange={(e) => setNewAptCustomerName(e.target.value)}
                          placeholder="Tên khách"
                          className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs"
                        />
                        <input
                          type="tel"
                          value={newAptPhone}
                          onChange={(e) => setNewAptPhone(e.target.value)}
                          placeholder="SĐT (tùy chọn)"
                          className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <select
                          value={newAptRole}
                          onChange={(e) => setNewAptRole(e.target.value as ContactRole)}
                          className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold"
                        >
                          <option value="chu_nha">Chủ nhà</option>
                          <option value="khach_thue">Khách thuê</option>
                          <option value="chua_ro">Chưa rõ</option>
                        </select>
                        <input
                          type="text"
                          value={newAptBrand}
                          onChange={(e) => setNewAptBrand(e.target.value)}
                          placeholder="Hãng máy (vd Karofi)"
                          className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleConfirmCreateApartmentInline(draft)}
                          className="h-9 flex-1 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
                        >
                          Tạo & Gắn căn
                        </button>
                        <button
                          type="button"
                          onClick={() => setCreatingAptForDraftId(null)}
                          className="h-9 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-600"
                        >
                          Hủy
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Loại việc + nguồn (Tôi chọn / AI đọc / Trống) + nút chọn nhanh 1 chạm */}
                {(() => {
                  const svcSource = getEffectiveServiceSource(draft);
                  const bankOnly = isBankOnlyDraft(draft);
                  return (
                    <div className="space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {draft.serviceTypes.length > 0 ? (
                            <>
                              {draft.serviceTypes.map((st) => (
                                <span
                                  key={st}
                                  className="rounded-lg bg-sky-100 px-2 py-0.5 font-extrabold text-sky-800"
                                >
                                  {SERVICE_LABELS[st]}
                                </span>
                              ))}
                              {draft.coreGroupsReplaced.map((cg) => (
                                <span
                                  key={cg}
                                  className="rounded-lg bg-slate-100 px-2 py-0.5 font-semibold text-slate-700"
                                >
                                  {CORE_GROUP_LABELS[cg]}
                                </span>
                              ))}
                            </>
                          ) : (
                            <span className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-0.5 font-extrabold text-rose-700">
                              Chưa chọn loại việc
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              svcSource === 'manual'
                                ? 'bg-emerald-100 text-emerald-800'
                                : svcSource === 'ai'
                                  ? 'bg-violet-100 text-violet-800'
                                  : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {svcSource === 'manual'
                              ? 'Tôi chọn'
                              : svcSource === 'ai'
                                ? 'AI đọc'
                                : 'Trống'}
                          </span>
                          {draft.status === 'pending' && svcSource === 'ai' && (
                            <button
                              type="button"
                              onClick={() => void handleConfirmAiServiceType(draft)}
                              className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-extrabold text-white active:bg-emerald-700"
                            >
                              ✓ Xác nhận
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Gợi ý riêng khi nháp chỉ có nguồn ngân hàng */}
                      {draft.status === 'pending' && bankOnly && (
                        <div className="text-[11px] font-semibold text-amber-800">
                          Chỉ có giao dịch tiền — hãy chọn loại việc
                        </div>
                      )}

                      {/* Nút chọn nhanh loại việc 1 chạm ngay trên thẻ */}
                      {draft.status === 'pending' && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {BACKFILL_QUICK_SERVICE_PRESETS.map((preset) => {
                            const isSelected =
                              svcSource === 'manual' &&
                              draft.serviceTypes.join(',') === preset.serviceTypes.join(',') &&
                              draft.coreGroupsReplaced.join(',') === preset.coreGroups.join(',');
                            return (
                              <button
                                key={preset.key}
                                type="button"
                                onClick={() =>
                                  void handleQuickSelectServicePreset(draft, preset.key)
                                }
                                className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                                  isSelected
                                    ? 'border-sky-600 bg-sky-600 text-white'
                                    : 'border-slate-200 bg-slate-50 text-slate-700 active:bg-sky-50'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {effectiveItems.length > 0 && (
                        <div className="text-slate-600">
                          Vật tư:{' '}
                          <strong className="text-slate-800">
                            {effectiveItems.map((it) => `${it.name} x${it.quantity}`).join(', ')}
                          </strong>
                        </div>
                      )}

                      {draft.bankTransaction && (
                        <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-2.5 py-1.5 text-[11px] text-emerald-900">
                          💳 CK {formatDateVN(draft.bankTransaction.dateISO)}:{' '}
                          {draft.bankTransaction.senderName
                            ? `${draft.bankTransaction.senderName} — `
                            : ''}
                          {draft.bankTransaction.content || 'Giao dịch tiền vào'}
                        </div>
                      )}

                      {draft.zaloSummary && (
                        <div className="rounded-xl bg-violet-50/70 border border-violet-200 px-2.5 py-1.5 text-[11px] text-violet-900">
                          💬 {draft.zaloSummary}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-sm font-black text-emerald-700">
                          {formatMoney(draft.collectedAmount)}
                        </span>
                        <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                          {PAYMENT_STATUS_LABELS[draft.paymentStatus]}
                          {draft.deductInventory ? ' • Có trừ kho' : ' • Không trừ kho'}
                        </span>
                        {isDateBeforeAuditBaseline(draft.dateISO, latestStockAudit) && (
                          <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            Trước kỳ kiểm kho – không ảnh hưởng tồn
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Cảnh báo hoa hồng nếu có người giới thiệu */}
                {refObj && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900">
                    Có Người giới thiệu ({refObj.name}): hoa hồng vẫn được tính — hãy kiểm tra trước khi đối soát!
                  </div>
                )}

                {/* Ảnh thu nhỏ (tối đa 2 ảnh đính kèm) */}
                {draft.photos.length > 0 && (
                  <div className="flex items-center gap-2 overflow-x-auto pt-0.5">
                    {draft.photos.slice(0, 4).map((p) => (
                      <DraftPhotoThumb key={p.id} photo={p} />
                    ))}
                    <span className="text-[10px] font-semibold text-slate-500">
                      {draft.attachPhotos
                        ? `Đính kèm tối đa ${Math.min(2, draft.photos.length)} ảnh`
                        : 'Không đính kèm ảnh'}
                    </span>
                  </div>
                )}

                {/* Nút "Không phải khách" cho giao dịch ngân hàng */}
                {draft.status === 'pending' && draft.sources.includes('bank') && (
                  <button
                    type="button"
                    onClick={() => void handleMarkNotCustomer(draft)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 underline"
                  >
                    <UserX className="h-3.5 w-3.5" />
                    Không phải khách (nhớ người chuyển, lần sau tự bỏ)
                  </button>
                )}

                {/* 3 nút hành động: Lưu / Sửa / Bỏ */}
                {draft.status === 'pending' ? (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <button
                      type="button"
                      disabled={!ready || Boolean(busyLabel)}
                      onClick={() => void saveDraftsToRealJobs([draft])}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400"
                    >
                      <Check className="h-4 w-4" />
                      Lưu
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingDraft({ ...draft });
                        setAptSearch('');
                      }}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl border border-sky-200 bg-sky-50 text-xs font-extrabold text-sky-800 active:bg-sky-100"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Sửa
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void db.backfillDrafts.update(draft.id, {
                          status: 'skipped',
                          updatedAt: new Date().toISOString(),
                        })
                      }
                      className="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 active:bg-slate-100"
                    >
                      <X className="h-4 w-4" />
                      Bỏ
                    </button>
                  </div>
                ) : draft.status === 'skipped' ? (
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        void db.backfillDrafts.update(draft.id, {
                          status: 'pending',
                          updatedAt: new Date().toISOString(),
                        })
                      }
                      className="flex h-9 flex-1 items-center justify-center gap-1 rounded-xl border border-sky-200 bg-sky-50 text-xs font-bold text-sky-800"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Đưa lại Chờ duyệt
                    </button>
                    <button
                      type="button"
                      onClick={() => void db.backfillDrafts.delete(draft.id)}
                      className="h-9 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700"
                    >
                      Xóa
                    </button>
                  </div>
                ) : (
                  <div className="text-[11px] font-bold text-emerald-700">
                    ✓ Đã lưu thành việc thật & đồng bộ
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL XÁC NHẬN SỐ LƯỢT AI TRƯỚC KHI CHẠY LÔ */}
      {aiBatchConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-violet-100 text-violet-700">
                <Sparkles className="h-6 w-6" />
              </span>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Xác nhận dùng AI ({aiBatchConfirm.estimatedCalls} lượt)
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {aiBatchConfirm.description}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAiBatchConfirm(null)}
                className="h-11 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAiBatch()}
                className="h-11 rounded-xl bg-violet-600 text-sm font-extrabold text-white"
              >
                Đồng ý chạy
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XÁC NHẬN LƯU TẤT CẢ NHÁP ĐỦ THÔNG TIN */}
      {bulkSaveConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl space-y-4">
            <h3 className="text-base font-extrabold text-slate-900">
              Lưu {bulkSaveConfirm.eligible.length} nháp đủ thông tin?
            </h3>
            <div className="space-y-2 text-xs leading-relaxed text-slate-600">
              <p>
                Sẽ lưu <strong>{bulkSaveConfirm.eligible.length} nháp</strong> (đủ căn + ngày chắc chắn + loại việc bạn đã chọn, không nghi trùng) thành việc thật và tính lại hạn thay lõi.
              </p>
              {bulkSaveConfirm.needManualReview.length > 0 && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-amber-950 space-y-1">
                  <div className="font-extrabold">
                    Còn {bulkSaveConfirm.needManualReview.length} nháp cần xem từng cái:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {bulkSaveConfirm.reasonLines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setBulkSaveConfirm(null)}
                className="h-11 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void saveDraftsToRealJobs(bulkSaveConfirm.eligible)}
                className="h-11 rounded-xl bg-emerald-600 text-sm font-extrabold text-white"
              >
                Xác nhận Lưu ({bulkSaveConfirm.eligible.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL SỬA NHANH 1 NHÁP */}
      {editingDraft && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Sửa nháp nhập bù</h3>
              <button
                type="button"
                onClick={() => setEditingDraft(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Ngày */}
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Ngày thi công *</label>
              <input
                type="date"
                value={editingDraft.dateISO || ''}
                onChange={(e) =>
                  setEditingDraft({
                    ...editingDraft,
                    dateISO: e.target.value,
                    dateUncertain: false,
                  })
                }
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
              />
            </div>

            {/* Chọn căn hộ */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-600">Căn hộ *</label>
              <input
                type="text"
                value={aptSearch}
                onChange={(e) => setAptSearch(e.target.value)}
                placeholder="Tìm mã căn hoặc tên khách..."
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs"
              />
              <div className="max-h-32 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                {editingAptCandidates.map((a) => {
                  const selected = editingDraft.matchedApartmentId === a.id;
                  const mac = machines.find((m) => m.apartmentId === a.id);
                  const ctId = a.currentTenantContactId || a.ownerContactId;
                  const ct = ctId ? contactById.get(ctId) : undefined;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() =>
                        setEditingDraft({
                          ...editingDraft,
                          matchedApartmentId: a.id,
                          matchedMachineId: mac?.id,
                          matchedContactId: ctId,
                          project: a.project,
                          unitCode: a.normalizedUnitCode || a.unitCode,
                          normalizedUnitCode: a.normalizedUnitCode,
                          customerName: ct?.name || editingDraft.customerName,
                          referrerId: a.defaultReferrerId || ct?.referrerId,
                        })
                      }
                      className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs ${
                        selected ? 'bg-sky-50 font-extrabold text-sky-900' : 'bg-white text-slate-700'
                      }`}
                    >
                      <span>
                        {a.normalizedUnitCode || a.unitCode} • {a.project}
                        {ct?.name ? ` (${ct.name})` : ''}
                      </span>
                      {selected && <Check className="h-4 w-4 text-sky-600" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Loại việc */}
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Loại việc *</label>
              <div className="flex flex-wrap gap-1.5">
                {SERVICE_OPTIONS.map((st) => {
                  const active = editingDraft.serviceTypes.includes(st);
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        const next = active
                          ? editingDraft.serviceTypes.filter((x) => x !== st)
                          : [...editingDraft.serviceTypes, st];
                        setEditingDraft({
                          ...editingDraft,
                          serviceTypes: next,
                          serviceTypeSource: next.length > 0 ? 'manual' : 'empty',
                          coreGroupsReplaced: next.includes('thay_loi')
                            ? editingDraft.coreGroupsReplaced
                            : [],
                          items: [],
                        });
                      }}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold ${
                        active
                          ? 'bg-sky-600 text-white'
                          : 'border border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      {SERVICE_LABELS[st]}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Nhóm lõi đã thay */}
            {editingDraft.serviceTypes.includes('thay_loi') && (
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Nhóm lõi đã thay (tự điền vật tư mặc định 6B.2)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {CORE_OPTIONS.map((cg) => {
                    const active = editingDraft.coreGroupsReplaced.includes(cg);
                    return (
                      <button
                        key={cg}
                        type="button"
                        onClick={() => {
                          const next = active
                            ? editingDraft.coreGroupsReplaced.filter((x) => x !== cg)
                            : [...editingDraft.coreGroupsReplaced, cg];
                          setEditingDraft({
                            ...editingDraft,
                            coreGroupsReplaced: next,
                            items: [], // Reset để tự điền lại theo vật tư mặc định 6B.2
                          });
                        }}
                        className={`rounded-full px-3 py-1.5 text-xs font-bold ${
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
              </div>
            )}

            {/* Tiền & Trạng thái thanh toán */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Số tiền thu (đ)</label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={editingDraft.collectedAmount}
                  onChange={(e) =>
                    setEditingDraft({
                      ...editingDraft,
                      collectedAmount: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Thanh toán</label>
                <select
                  value={editingDraft.paymentStatus}
                  onChange={(e) =>
                    setEditingDraft({
                      ...editingDraft,
                      paymentStatus: e.target.value as PaymentStatus,
                    })
                  }
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                >
                  <option value="da_thu_tien_mat">Đã thu tiền mặt</option>
                  <option value="da_chuyen_khoan">Đã chuyển khoản</option>
                  <option value="chua_thu">Chưa thu</option>
                </select>
              </div>
            </div>

            {/* Công tắc Trừ kho & Đính kèm ảnh */}
            <div className="space-y-2 rounded-2xl bg-slate-50 p-3 text-xs">
              <label className="flex items-center justify-between gap-2 font-bold text-slate-700">
                <span>Trừ kho vật tư cho việc này (mặc định TẮT)</span>
                <input
                  type="checkbox"
                  checked={editingDraft.deductInventory}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, deductInventory: e.target.checked })
                  }
                  className="h-5 w-5 accent-sky-600"
                />
              </label>
              {isDateBeforeAuditBaseline(editingDraft.dateISO, latestStockAudit) && latestStockAudit && (
                <p className="text-[11px] font-bold text-amber-800">
                  Trước kỳ kiểm kho ({formatDateVN(latestStockAudit.auditDate)}) – không ảnh hưởng tồn dù bật Trừ kho.
                </p>
              )}
              {editingDraft.photos.length > 0 && (
                <label className="flex items-center justify-between gap-2 font-bold text-slate-700">
                  <span>Đính kèm tối đa 2 ảnh (nén ≤300KB)</span>
                  <input
                    type="checkbox"
                    checked={editingDraft.attachPhotos}
                    onChange={(e) =>
                      setEditingDraft({ ...editingDraft, attachPhotos: e.target.checked })
                    }
                    className="h-5 w-5 accent-sky-600"
                  />
                </label>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleSaveEditedDraft()}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu chỉnh sửa nháp
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
