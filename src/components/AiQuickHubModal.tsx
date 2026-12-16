import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CalendarPlus,
  Camera,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  FileText,
  KeyRound,
  Loader2,
  MessageCircle,
  MessageSquareText,
  Mic,
  MicOff,
  ReceiptText,
  ScanLine,
  Send,
  Sparkles,
  Store,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  Apartment,
  Contact,
  CustomerSource,
  MaterialGroup,
} from '../types/models';
import {
  applyVerifiedBillToInventory,
  getAiAvailability,
  recordAiLearningCorrection,
  runBillScannerAI,
  runCustomerChatReaderAI,
  runMachineLabelScannerAI,
  runVoiceQuickEntryAI,
} from '../ai/aiActions';
import { buildManualGeminiBillPrompt } from '../ai/prompts';
import { parseSafeJSONFromAiText, type AiInlineMediaPart } from '../ai/provider';
import {
  buildBillReconciliationPreview,
  matchCustomerFromChat,
  validateBillScannerJSON,
  type BillPreviewLine,
  type BillReconciliationPreview,
  type CustomerChatAnalysisResult,
  type MachineLabelScanResult,
  type VoiceQuickEntryResult,
  type VoiceQuickIntent,
} from '../ai/schemas';
import { MACHINE_TYPE_LABEL_MAP } from '../data/machinePresets';
import { normalizeUnitCode } from '../utils/unitCode';
import {
  formatMoney,
  MATERIAL_GROUP_LABELS,
  SOURCE_LABELS,
  todayISO,
} from '../utils/format';
import { copyToClipboard } from '../utils/messaging';
import { blobToBase64, compressImageForAI } from '../utils/photoUtils';
import { getLocalDeviceId, newUUID } from '../utils/uuid';
import { normalizePhoneVN } from '../utils/zalo';
import { MessageSheet } from './MessageSheet';
import type { InquiryQuickSeed } from './InquiryQuickFormModal';
import type { QuickJobPrefill } from './TodayView';

export type AiHubTab = 'voice' | 'bill' | 'chat' | 'label';

interface AiQuickHubModalProps {
  initialTab?: AiHubTab;
  onClose: () => void;
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenQuickInquiry?: (seed?: InquiryQuickSeed) => void;
  onOpenAiSettings: () => void;
  onOpenMachineConsult: () => void;
  onOpenTroubleshooter?: (seed?: { apartmentId?: string; description?: string }) => void;
  onNotify: (msg: string) => void;
}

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

const INTENT_LABELS: Record<VoiceQuickIntent, string> = {
  create_job: 'Tạo công việc',
  create_appointment: 'Tạo lịch hẹn',
  purchase_stock: 'Nhập kho vật tư',
  add_customer: 'Thêm khách hàng mới',
  add_note: 'Lưu Sổ tay',
};

const CHAT_INTENT_LABELS: Record<CustomerChatAnalysisResult['intent'], string> = {
  hen_lich: 'Khách hẹn lịch',
  bao_hong: 'Khách báo hỏng máy',
  hoi_gia: 'Khách hỏi giá dịch vụ',
  hoi_mua_may: 'Khách hỏi mua máy mới',
  khac: 'Yêu cầu khác',
};

export function AiQuickHubModal({
  initialTab = 'voice',
  onClose,
  onOpenQuickJob,
  onOpenQuickInquiry,
  onOpenAiSettings,
  onOpenMachineConsult,
  onOpenTroubleshooter,
  onNotify,
}: AiQuickHubModalProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const aliases =
    useLiveQuery(() => db.materialAliases.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const templates =
    useLiveQuery(() => db.templates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];

  const today = todayISO();
  const [tab, setTab] = useState<AiHubTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // ---------------- TAB 1: VOICE / TEXT QUICK ENTRY ----------------
  const [voiceTextInput, setVoiceTextInput] = useState('');
  const [recording, setRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const [voiceRawResult, setVoiceRawResult] = useState<VoiceQuickEntryResult | null>(null);
  const [voiceDraft, setVoiceDraft] = useState<VoiceQuickEntryResult | null>(null);

  // ---------------- TAB 2: BILL SCANNER ----------------
  const billInputRef = useRef<HTMLInputElement | null>(null);
  const [billImages, setBillImages] = useState<AiInlineMediaPart[]>([]);
  const [billPreview, setBillPreview] = useState<BillReconciliationPreview | null>(null);
  const [showManualBillJson, setShowManualBillJson] = useState(false);
  const [manualBillJsonText, setManualBillJsonText] = useState('');
  const [savingBill, setSavingBill] = useState(false);

  // ---------------- TAB 3: CUSTOMER CHAT READER ----------------
  const chatImgInputRef = useRef<HTMLInputElement | null>(null);
  const [chatText, setChatText] = useState('');
  const [chatImages, setChatImages] = useState<AiInlineMediaPart[]>([]);
  const [chatResult, setChatResult] = useState<CustomerChatAnalysisResult | null>(null);
  const [newChatCustSource, setNewChatCustSource] = useState<CustomerSource>('zalo_tu_nhan');
  const [replyMessageSheet, setReplyMessageSheet] = useState<{
    contact?: Contact;
    apartment?: Apartment;
    initialMessage: string;
    subtitle: string;
  } | null>(null);

  // ---------------- TAB 4: MACHINE LABEL / CORE SCANNER ----------------
  const labelInputRef = useRef<HTMLInputElement | null>(null);
  const [labelResult, setLabelResult] = useState<MachineLabelScanResult | null>(null);

  const availVoice = getAiAvailability(settings, 'voice_quick_entry');
  const availBill = getAiAvailability(settings, 'bill_scanner');
  const availChat = getAiAvailability(settings, 'customer_chat_reader');
  const availLabel = getAiAvailability(settings, 'machine_label_scanner');

  const activeMaterials = useMemo(
    () => [...materials].filter((m) => m.active).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    [materials]
  );

  // =========================================================================
  // HANDLERS: VOICE / TEXT QUICK ENTRY
  // =========================================================================

  async function startVoiceRecording() {
    if (recording || busy) return;
    if (!availVoice.available) {
      setErrorMsg(availVoice.reason || 'Chưa sẵn sàng dùng AI.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg('Lỗi micro: Trình duyệt không hỗ trợ ghi âm — bạn vẫn có thể gõ chữ vào ô bên dưới để hỏi AI bình thường.');
      return;
    }
    setErrorMsg(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType =
        typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size < 400) {
          setErrorMsg('Lỗi micro: Ghi âm quá ngắn — hãy giữ nút và nói rõ hơn, hoặc gõ chữ vào ô bên dưới.');
          return;
        }
        setBusy(true);
        try {
          const base64Data = await blobToBase64(blob);
          const res = await runVoiceQuickEntryAI({
            audioMedia: {
              mimeType: blob.type || 'audio/webm',
              base64Data,
            },
          });
          setVoiceRawResult(res);
          setVoiceDraft({ ...res });
          setVoiceTextInput(res.transcript);
        } catch (err) {
          setErrorMsg(`Lỗi gọi AI: ${err instanceof Error ? err.message : 'Không phân tích được giọng nói.'}`);
        } finally {
          setBusy(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setErrorMsg('Lỗi micro: Chưa được cấp quyền Micro trên trình duyệt. Bạn vẫn có thể gõ chữ bên dưới để dùng AI bình thường.');
    }
  }

  function stopVoiceRecording() {
    if (!recording || !mediaRecorderRef.current) return;
    setRecording(false);
    try {
      mediaRecorderRef.current.stop();
    } catch {
      // ignore
    }
  }

  async function handleAnalyzeVoiceText() {
    const clean = voiceTextInput.trim();
    if (!clean || busy) return;
    if (!availVoice.available) {
      setErrorMsg(availVoice.reason || 'Chưa sẵn sàng dùng AI.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await runVoiceQuickEntryAI({ userText: clean });
      setVoiceRawResult(res);
      setVoiceDraft({ ...res });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi phân tích câu nói.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyVoiceDraft() {
    if (!voiceDraft) return;
    // Nguyên tắc #7: nếu chủ app sửa khác kết quả AI gốc -> lưu ví dụ học!
    if (
      voiceRawResult &&
      JSON.stringify(voiceDraft) !== JSON.stringify(voiceRawResult)
    ) {
      await recordAiLearningCorrection({
        feature: 'voice_quick_entry',
        inputSummary: voiceDraft.transcript || voiceTextInput,
        correctedOutput: JSON.stringify({
          intent: voiceDraft.intent,
          project: voiceDraft.project,
          unitCode: voiceDraft.unitCode,
          customerName: voiceDraft.customerName,
          status: voiceDraft.status,
          collectedAmount: voiceDraft.collectedAmount,
          dateISO: voiceDraft.dateISO,
          timeHHmm: voiceDraft.timeHHmm,
        }),
      });
    }

    if (voiceDraft.intent === 'add_note') {
      const nowISO = new Date().toISOString();
      await db.notebook.put({
        id: newUUID(),
        title: voiceDraft.noteTitle || voiceDraft.summary || 'Ghi chú nhanh (AI)',
        content: voiceDraft.noteContent || voiceDraft.transcript,
        pinned: false,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId: getLocalDeviceId(),
        deleted: false,
      });
      onNotify('Đã lưu ghi chú mới vào Sổ tay!');
      onClose();
      return;
    }

    if (voiceDraft.intent === 'purchase_stock' && voiceDraft.purchaseLines?.length) {
      const preview = buildBillReconciliationPreview({
        scanned: {
          supplier: voiceDraft.supplier,
          dateISO: voiceDraft.dateISO || today,
          billTotal: voiceDraft.purchaseLines.reduce((s, l) => s + l.quantity * l.unitCost, 0),
          note: `Nhập nhanh từ giọng nói: ${voiceDraft.transcript}`,
          items: voiceDraft.purchaseLines.map((l) => ({
            rawName: l.itemName,
            quantity: l.quantity,
            unitCost: l.unitCost,
            lineTotal: l.quantity * l.unitCost,
          })),
          uncertainFields: voiceDraft.uncertainFields,
        },
        materials,
        aliases,
        fallbackDateISO: today,
      });
      setBillPreview(preview);
      setTab('bill');
      onNotify('Đã chuyển sang màn Xem trước Phiếu nhập kho để bạn kiểm tra & bấm Lưu!');
      return;
    }

    if (voiceDraft.intent === 'add_customer') {
      const nowISO = new Date().toISOString();
      const deviceId = getLocalDeviceId();
      const ctId = newUUID();
      const aptId = newUUID();
      const cleanPhone = normalizePhoneVN(voiceDraft.phone) || undefined;
      const cleanUnit = (voiceDraft.unitCode || '').trim();
      await db.transaction('rw', [db.contacts, db.apartments], async () => {
        await db.contacts.put({
          id: ctId,
          name: voiceDraft.customerName || 'Khách mới',
          phone: cleanPhone,
          source: voiceDraft.customerSource || 'zalo_tu_nhan',
          role: 'chua_ro',
          notes: voiceDraft.notes,
          createdAt: nowISO,
          updatedAt: nowISO,
          deviceId,
          deleted: false,
        });
        await db.apartments.put({
          id: aptId,
          project: voiceDraft.project || 'Nhà riêng',
          unitCode: cleanUnit,
          normalizedUnitCode: normalizeUnitCode(cleanUnit),
          detailAddress: cleanUnit,
          occupancyHistory: [{ contactId: ctId, role: 'chua_ro', fromDate: today, isCurrent: true }],
          notes: voiceDraft.notes,
          createdAt: nowISO,
          updatedAt: nowISO,
          deviceId,
          deleted: false,
        });
      });
      onNotify(`Đã thêm khách "${voiceDraft.customerName || 'Khách mới'}" thành công!`);
      onClose();
      return;
    }

    // create_job hoặc create_appointment -> tìm khách/căn khớp sẵn rồi mở QuickJobForm đã điền sẵn!
    const matched = matchCustomerFromChat({
      phone: voiceDraft.phone,
      unitCode: voiceDraft.unitCode,
      project: voiceDraft.project,
      customerName: voiceDraft.customerName,
      contacts,
      apartments,
    });

    onClose();
    onOpenQuickJob({
      apartmentId: matched.apartment?.id,
      contactId: matched.contact?.id,
      status:
        voiceDraft.intent === 'create_appointment'
          ? 'hen'
          : voiceDraft.status || 'da_xong',
      serviceTypes: voiceDraft.serviceTypes?.length ? voiceDraft.serviceTypes : ['thay_loi'],
      coreGroups: voiceDraft.coreGroups,
      scheduledDate: voiceDraft.dateISO,
      scheduledTime: voiceDraft.timeHHmm,
      collectedAmount: voiceDraft.collectedAmount,
      notes: voiceDraft.notes || voiceDraft.transcript,
      newProject: !matched.apartment ? voiceDraft.project : undefined,
      newUnitCode: !matched.apartment ? voiceDraft.unitCode : undefined,
      newCustomerName: !matched.apartment ? voiceDraft.customerName : undefined,
      newPhone: !matched.apartment ? voiceDraft.phone : undefined,
      newSource: !matched.apartment ? voiceDraft.customerSource : undefined,
    });
  }

  // =========================================================================
  // HANDLERS: BILL SCANNER (CHỤP HÓA ĐƠN NHẬP HÀNG)
  // =========================================================================

  async function handlePickBillImages(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const compressed: AiInlineMediaPart[] = [];
      for (const f of files.slice(0, 4)) {
        const c = await compressImageForAI(f);
        compressed.push({ mimeType: c.mimeType, base64Data: c.base64 });
      }
      setBillImages(compressed);
      if (availBill.available) {
        const preview = await runBillScannerAI({ images: compressed, useProModel: false });
        setBillPreview(preview);
      } else {
        setErrorMsg(availBill.reason || 'Chưa có khóa AI — bạn có thể dùng cách "Đọc bill bằng app Gemini" bên dưới.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không đọc được hóa đơn.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRescanBillPro() {
    if (billImages.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const preview = await runBillScannerAI({ images: billImages, useProModel: true });
      setBillPreview(preview);
      onNotify('Đã đọc lại hóa đơn kỹ hơn bằng model Pro!');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không đọc lại được hóa đơn.');
    } finally {
      setBusy(false);
    }
  }

  function handleParseManualBillJson() {
    setErrorMsg(null);
    try {
      const raw = parseSafeJSONFromAiText(manualBillJsonText);
      const scanned = validateBillScannerJSON(raw);
      const preview = buildBillReconciliationPreview({
        scanned,
        materials,
        aliases,
        fallbackDateISO: today,
      });
      setBillPreview(preview);
      setShowManualBillJson(false);
      onNotify(`Đã nạp ${preview.lines.length} dòng từ JSON Gemini — kiểm tra rồi bấm Lưu!`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'JSON dán vào chưa đúng định dạng.');
    }
  }

  function updateBillLine(lineKey: string, patch: Partial<BillPreviewLine>) {
    setBillPreview((prev) => {
      if (!prev) return prev;
      const nextLines = prev.lines.map((l) => (l.lineKey === lineKey ? { ...l, ...patch } : l));
      const computedLinesTotal = nextLines.reduce((s, l) => s + l.quantity * l.unitCost, 0);
      const totalDiff = computedLinesTotal - prev.billTotal;
      return {
        ...prev,
        lines: nextLines,
        computedLinesTotal,
        totalDiff,
        totalsMatch: Math.abs(totalDiff) <= 1000,
      };
    });
  }

  async function handleConfirmSaveBill() {
    if (!billPreview || savingBill) return;
    setSavingBill(true);
    try {
      const res = await applyVerifiedBillToInventory({
        supplier: billPreview.supplier,
        dateISO: billPreview.dateISO,
        note: billPreview.note,
        lines: billPreview.lines,
        originalBillSummary: `${billPreview.supplier || 'NCC'} (${billPreview.lines.length} dòng, ${formatMoney(billPreview.billTotal)})`,
      });
      onNotify(
        `Đã lưu Phiếu nhập kho (${res.linesCount} dòng • ${formatMoney(res.receiptTotal)} • học ${res.aliasesSaved} bí danh mới)!`
      );
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không lưu được phiếu nhập kho.');
    } finally {
      setSavingBill(false);
    }
  }

  // =========================================================================
  // HANDLERS: CUSTOMER CHAT READER (ĐỌC TIN KHÁCH ZALO)
  // =========================================================================

  async function handlePickChatScreenshots(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next: AiInlineMediaPart[] = [...chatImages];
      for (const f of files.slice(0, 5)) {
        const c = await compressImageForAI(f);
        next.push({ mimeType: c.mimeType, base64Data: c.base64 });
      }
      setChatImages(next.slice(0, 6));
    } catch {
      setErrorMsg('Không nén được ảnh chụp màn hình.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAnalyzeCustomerChat() {
    if ((!chatText.trim() && chatImages.length === 0) || busy) {
      setErrorMsg('Hãy dán tin nhắn khách hoặc chọn ít nhất 1 ảnh chụp màn hình chat Zalo.');
      return;
    }
    if (!availChat.available) {
      setErrorMsg(availChat.reason || 'Chưa sẵn sàng dùng AI.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await runCustomerChatReaderAI({
        chatText: chatText.trim() || undefined,
        screenshots: chatImages.length > 0 ? chatImages : undefined,
      });
      setChatResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không phân tích được tin nhắn khách.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNewCustomerFromChat() {
    if (!chatResult) return;
    const nowISO = new Date().toISOString();
    const deviceId = getLocalDeviceId();
    const ctId = newUUID();
    const aptId = newUUID();
    const cleanPhone = normalizePhoneVN(chatResult.phone) || undefined;
    const cleanUnit = (chatResult.unitCode || '').trim();
    await db.transaction('rw', [db.contacts, db.apartments], async () => {
      await db.contacts.put({
        id: ctId,
        name: chatResult.customerName || 'Khách Zalo mới',
        phone: cleanPhone,
        zaloName: chatResult.customerName || undefined,
        source: newChatCustSource,
        role: 'chua_ro',
        notes: chatResult.summary,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
      await db.apartments.put({
        id: aptId,
        project: chatResult.project || 'Nhà riêng',
        unitCode: cleanUnit,
        normalizedUnitCode: normalizeUnitCode(cleanUnit),
        detailAddress: cleanUnit,
        occupancyHistory: [{ contactId: ctId, role: 'chua_ro', fromDate: today, isCurrent: true }],
        notes: chatResult.summary,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    });
    setChatResult((prev) =>
      prev
        ? {
            ...prev,
            matchedContactId: ctId,
            matchedApartmentId: aptId,
            matchedLabel: `${cleanUnit || chatResult.project || 'Nhà riêng'} • ${chatResult.customerName || 'Khách mới'}`,
          }
        : prev
    );
    onNotify('Đã lưu khách hàng mới vào sổ!');
  }

  // =========================================================================
  // HANDLERS: MACHINE LABEL / CORE SCANNER
  // =========================================================================

  async function handlePickLabelImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!availLabel.available) {
      setErrorMsg(availLabel.reason || 'Chưa sẵn sàng dùng AI.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const c = await compressImageForAI(file);
      const res = await runMachineLabelScannerAI({
        image: { mimeType: c.mimeType, base64Data: c.base64 },
      });
      setLabelResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không đọc được tem máy / lõi lọc.');
    } finally {
      setBusy(false);
    }
  }

  const isUncertain = (list: string[] | undefined, field: string) =>
    Boolean(list?.some((f) => f.toLowerCase().includes(field.toLowerCase())));

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-3">
      <div className="max-h-[93vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-600 to-sky-600 text-white shadow-xs">
              <Sparkles className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Trợ lý AI — Nói / Chụp / Dán</h3>
              <p className="text-[11px] text-slate-500">
                AI chỉ gợi ý • Bạn xem trước & sửa rồi mới bấm Lưu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Cảnh báo nếu chưa có khóa API hoặc mất mạng */}
        {(!settings.apiKey || (typeof navigator !== 'undefined' && !navigator.onLine)) && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            <div className="min-w-0">
              <strong>
                {typeof navigator !== 'undefined' && !navigator.onLine
                  ? 'Đang mất mạng'
                  : 'Chưa nhập khóa API Gemini'}
              </strong>
              <div className="text-[11px] text-amber-800">
                {typeof navigator !== 'undefined' && !navigator.onLine
                  ? 'Cần Internet để gọi AI (các chức năng khác vẫn chạy offline).'
                  : 'Nhập khóa miễn phí từ Google AI Studio để dùng ngay.'}
              </div>
            </div>
            {!settings.apiKey && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAiSettings();
                }}
                className="flex h-9 shrink-0 items-center gap-1 rounded-xl bg-amber-600 px-3 text-xs font-extrabold text-white"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Cài khóa
              </button>
            )}
          </div>
        )}

        {/* 4 Tab AI */}
        <div className="grid grid-cols-4 gap-1 rounded-2xl bg-slate-100 p-1">
          {(
            [
              { key: 'voice', label: 'Nói / Gõ', icon: Mic },
              { key: 'bill', label: 'Hóa đơn', icon: ReceiptText },
              { key: 'chat', label: 'Tin khách', icon: MessageSquareText },
              { key: 'label', label: 'Tem máy', icon: ScanLine },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setTab(t.key);
                  setErrorMsg(null);
                }}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-extrabold ${
                  tab === t.key ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Lỗi nhẹ nhàng tiếng Việt */}
        {errorMsg && (
          <div className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <div className="flex-1">{errorMsg}</div>
          </div>
        )}

        {busy && (
          <div className="flex items-center justify-center gap-2 rounded-2xl bg-violet-50 p-4 text-xs font-extrabold text-violet-800">
            <Loader2 className="h-5 w-5 animate-spin" />
            Đang nhờ Gemini phân tích...
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 1: NÓI / GÕ NHẬP LIỆU NHANH                                   */}
        {/* ================================================================= */}
        {tab === 'voice' && (
          <div className="space-y-3">
            {/* Nút Giữ để nói thật to (dùng được khi tay ướt!) */}
            <button
              type="button"
              disabled={busy || !availVoice.available}
              onPointerDown={() => void startVoiceRecording()}
              onPointerUp={stopVoiceRecording}
              onPointerCancel={stopVoiceRecording}
              onClick={() => {
                if (recording) stopVoiceRecording();
              }}
              className={`flex h-20 w-full select-none flex-col items-center justify-center gap-1 rounded-3xl text-sm font-black shadow-md transition ${
                recording
                  ? 'bg-rose-600 text-white animate-pulse'
                  : availVoice.available
                    ? 'bg-gradient-to-r from-violet-600 to-sky-600 text-white active:scale-[0.99]'
                    : 'bg-slate-200 text-slate-400'
              }`}
            >
              {recording ? <MicOff className="h-7 w-7" /> : <Mic className="h-7 w-7" />}
              <span>{recording ? 'Đang ghi âm... thả tay ra để gửi AI' : 'GIỮ ĐỂ NÓI (gửi thẳng Gemini)'}</span>
            </button>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-slate-500">
                Hoặc gõ / dán nhanh (vd: "căn A1203 Vinhomes thay 3 lõi thô thu 4 trăm rưỡi xong rồi")
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={voiceTextInput}
                  onChange={(e) => setVoiceTextInput(e.target.value)}
                  placeholder="Gõ nhanh câu nói..."
                  className="h-11 flex-1 rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                />
                <button
                  type="button"
                  disabled={busy || !voiceTextInput.trim() || !availVoice.available}
                  onClick={() => void handleAnalyzeVoiceText()}
                  className="flex h-11 shrink-0 items-center justify-center gap-1 rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  Đọc
                </button>
              </div>
            </div>

            {/* Màn hình Xem trước & Sửa trước khi mở form / lưu */}
            {voiceDraft && (
              <div className="rounded-3xl border border-violet-200 bg-violet-50/40 p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-lg bg-violet-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                    {INTENT_LABELS[voiceDraft.intent]}
                  </span>
                  <select
                    value={voiceDraft.intent}
                    onChange={(e) =>
                      setVoiceDraft({ ...voiceDraft, intent: e.target.value as VoiceQuickIntent })
                    }
                    className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-[11px] font-bold"
                  >
                    {(Object.keys(INTENT_LABELS) as VoiceQuickIntent[]).map((k) => (
                      <option key={k} value={k}>
                        Đổi sang: {INTENT_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>

                {voiceDraft.transcript && (
                  <div className="rounded-xl bg-white p-2 text-[11px] italic text-slate-600 border border-slate-200">
                    Chép lời: "{voiceDraft.transcript}"
                  </div>
                )}

                {voiceDraft.intent !== 'add_note' && voiceDraft.intent !== 'purchase_stock' && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Dự án / Tòa</label>
                      <input
                        type="text"
                        value={voiceDraft.project || ''}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, project: e.target.value })}
                        className={`h-9 w-full rounded-xl border px-2.5 text-xs font-bold ${
                          isUncertain(voiceDraft.uncertainFields, 'project')
                            ? 'border-amber-400 bg-amber-50'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Mã căn</label>
                      <input
                        type="text"
                        value={voiceDraft.unitCode || ''}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, unitCode: e.target.value })}
                        className={`h-9 w-full rounded-xl border px-2.5 text-xs font-bold ${
                          isUncertain(voiceDraft.uncertainFields, 'unitCode')
                            ? 'border-amber-400 bg-amber-50'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Tên khách</label>
                      <input
                        type="text"
                        value={voiceDraft.customerName || ''}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, customerName: e.target.value })}
                        className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Số tiền thu (đ)</label>
                      <input
                        type="number"
                        inputMode="numeric"
                        value={voiceDraft.collectedAmount ?? ''}
                        onChange={(e) =>
                          setVoiceDraft({
                            ...voiceDraft,
                            collectedAmount: Number(e.target.value) || undefined,
                          })
                        }
                        className={`h-9 w-full rounded-xl border px-2.5 text-xs font-black ${
                          isUncertain(voiceDraft.uncertainFields, 'collectedAmount')
                            ? 'border-amber-400 bg-amber-50'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Ngày</label>
                      <input
                        type="date"
                        value={voiceDraft.dateISO || ''}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, dateISO: e.target.value })}
                        className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Giờ hẹn</label>
                      <input
                        type="time"
                        value={voiceDraft.timeHHmm || ''}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, timeHHmm: e.target.value })}
                        className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                      />
                    </div>
                  </div>
                )}

                {voiceDraft.intent === 'add_customer' && (
                  <div>
                    <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Khách từ đâu?</label>
                    <select
                      value={voiceDraft.customerSource || 'zalo_tu_nhan'}
                      onChange={(e) =>
                        setVoiceDraft({ ...voiceDraft, customerSource: e.target.value as CustomerSource })
                      }
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                    >
                      {ALL_SOURCES.map((s) => (
                        <option key={s} value={s}>
                          {SOURCE_LABELS[s]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {voiceDraft.intent === 'purchase_stock' && voiceDraft.purchaseLines && (
                  <div className="space-y-1 rounded-xl bg-white p-2.5 border border-slate-200">
                    <div className="font-extrabold text-slate-800">
                      Nơi mua: {voiceDraft.supplier || 'Chưa rõ'}
                    </div>
                    {voiceDraft.purchaseLines.map((l, i) => (
                      <div key={i} className="flex justify-between text-[11px]">
                        <span>
                          {l.itemName} × {l.quantity}
                        </span>
                        <strong>{formatMoney(l.unitCost)}/cái</strong>
                      </div>
                    ))}
                  </div>
                )}

                {voiceDraft.intent === 'add_note' && (
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={voiceDraft.noteTitle || ''}
                      onChange={(e) => setVoiceDraft({ ...voiceDraft, noteTitle: e.target.value })}
                      placeholder="Tiêu đề sổ tay..."
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                    />
                    <textarea
                      rows={2}
                      value={voiceDraft.noteContent || voiceDraft.transcript}
                      onChange={(e) => setVoiceDraft({ ...voiceDraft, noteContent: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 bg-white p-2 text-xs"
                    />
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleApplyVoiceDraft()}
                  className="flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {voiceDraft.intent === 'create_job' || voiceDraft.intent === 'create_appointment'
                    ? 'Mở form Tạo việc đã điền sẵn'
                    : voiceDraft.intent === 'purchase_stock'
                      ? 'Mở xem trước Phiếu nhập kho'
                      : 'Xác nhận Lưu ngay'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: CHỤP HÓA ĐƠN NHẬP HÀNG → PHIẾU NHẬP KHO CHẶNG 5            */}
        {/* ================================================================= */}
        {tab === 'bill' && (
          <div className="space-y-3">
            <input
              ref={billInputRef}
              type="file"
              accept="image/*"
              multiple
              capture="environment"
              onChange={(e) => void handlePickBillImages(e)}
              className="hidden"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy || !availBill.available}
                onClick={() => billInputRef.current?.click()}
                className={`flex h-12 items-center justify-center gap-1.5 rounded-2xl text-xs font-extrabold ${
                  availBill.available
                    ? 'bg-sky-600 text-white active:bg-sky-700'
                    : 'bg-slate-200 text-slate-400'
                }`}
              >
                <Camera className="h-4 w-4" />
                Chụp / Chọn hóa đơn
              </button>
              <button
                type="button"
                onClick={() => setShowManualBillJson((v) => !v)}
                className="flex h-12 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-slate-50 px-2 text-xs font-extrabold text-slate-700"
              >
                <ClipboardPaste className="h-4 w-4" />
                Dùng app Gemini (0 khóa)
              </button>
            </div>

            {/* Dự phòng không cần khóa API (mục 3.8) */}
            {showManualBillJson && (
              <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 space-y-2 text-xs">
                <div className="font-extrabold text-sky-950">
                  Dự phòng không cần khóa API:
                </div>
                <p className="text-[11px] text-sky-900">
                  Bước 1: Chép câu lệnh gửi kèm ảnh hóa đơn vào app Gemini miễn phí. Bước 2: Dán khối JSON Gemini trả về vào ô dưới đây.
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(buildManualGeminiBillPrompt(today));
                    onNotify(ok ? 'Đã chép câu lệnh đọc hóa đơn!' : 'Không thể chép.');
                  }}
                  className="flex h-9 w-full items-center justify-center gap-1 rounded-xl bg-white border border-sky-300 font-extrabold text-sky-800"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Chép câu lệnh gửi app Gemini
                </button>
                <textarea
                  rows={4}
                  value={manualBillJsonText}
                  onChange={(e) => setManualBillJsonText(e.target.value)}
                  placeholder='Dán JSON kết quả vào đây (vd: {"supplier":"...", "items":[...]})'
                  className="w-full rounded-xl border border-slate-300 bg-white p-2 font-mono text-[11px]"
                />
                <button
                  type="button"
                  disabled={!manualBillJsonText.trim()}
                  onClick={handleParseManualBillJson}
                  className="h-9 w-full rounded-xl bg-sky-600 font-extrabold text-white disabled:opacity-50"
                >
                  Xem trước hóa đơn từ JSON
                </button>
              </div>
            )}

            {/* Xem trước hóa đơn Xanh / Vàng / Đỏ + Đối chiếu tổng */}
            {billPreview && (
              <div className="space-y-3 rounded-3xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-slate-900">Xem trước Phiếu nhập kho</span>
                  {billImages.length > 0 && availBill.available && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRescanBillPro()}
                      className="rounded-lg bg-violet-100 px-2.5 py-1 text-[11px] font-extrabold text-violet-800"
                    >
                      Đọc lại kỹ hơn (Pro)
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Nơi mua / NCC</label>
                    <input
                      type="text"
                      value={billPreview.supplier}
                      onChange={(e) => setBillPreview({ ...billPreview, supplier: e.target.value })}
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-bold text-slate-500">Ngày nhập</label>
                    <input
                      type="date"
                      value={billPreview.dateISO}
                      onChange={(e) => setBillPreview({ ...billPreview, dateISO: e.target.value })}
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                    />
                  </div>
                </div>

                {/* Đối chiếu tổng tiền hóa đơn vs tổng các dòng */}
                <div
                  className={`rounded-2xl border p-2.5 font-bold ${
                    billPreview.totalsMatch
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-amber-300 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div className="flex justify-between">
                    <span>Tổng dòng hàng: {formatMoney(billPreview.computedLinesTotal)}</span>
                    <span>Tổng bill: {formatMoney(billPreview.billTotal)}</span>
                  </div>
                  <div className="mt-0.5 text-[11px]">
                    {billPreview.totalsMatch
                      ? 'Khớp tổng hóa đơn ✓'
                      : `Chênh lệch ${formatMoney(billPreview.totalDiff)} — hãy kiểm tra lại SL/đơn giá các dòng!`}
                  </div>
                </div>

                {/* Danh sách dòng hàng (Xanh / Vàng / Đỏ) */}
                <div className="space-y-2">
                  {billPreview.lines.map((line) => (
                    <div
                      key={line.lineKey}
                      className={`rounded-2xl border p-2.5 space-y-2 ${
                        line.matchConfidence === 'green'
                          ? 'border-emerald-300 bg-emerald-50/40'
                          : line.matchConfidence === 'yellow'
                            ? 'border-amber-300 bg-amber-50/60'
                            : 'border-rose-300 bg-rose-50/50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-extrabold text-slate-900">Trên bill: {line.rawName}</div>
                          <div className="text-[10px] font-semibold text-slate-600">{line.matchReason}</div>
                        </div>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                            line.matchConfidence === 'green'
                              ? 'bg-emerald-600 text-white'
                              : line.matchConfidence === 'yellow'
                                ? 'bg-amber-500 text-white'
                                : 'bg-rose-600 text-white'
                          }`}
                        >
                          {line.matchConfidence === 'green'
                            ? 'Khớp chắc'
                            : line.matchConfidence === 'yellow'
                              ? 'Cần xem'
                              : 'Mới'}
                        </span>
                      </div>

                      <select
                        value={line.matchedMaterialId || '__NEW__'}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === '__NEW__') {
                            updateBillLine(line.lineKey, {
                              matchedMaterialId: undefined,
                              createNewMaterialName: line.rawName,
                              matchConfidence: 'red',
                            });
                          } else {
                            updateBillLine(line.lineKey, {
                              matchedMaterialId: v,
                              createNewMaterialName: undefined,
                              matchConfidence: 'green',
                              matchReason: 'Đã chọn vật tư — sẽ lưu bí danh tự động',
                            });
                          }
                        }}
                        className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                      >
                        <option value="__NEW__">+ Tạo vật tư mới trong danh mục</option>
                        {activeMaterials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>

                      {!line.matchedMaterialId && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="text"
                            value={line.createNewMaterialName || ''}
                            onChange={(e) =>
                              updateBillLine(line.lineKey, { createNewMaterialName: e.target.value })
                            }
                            placeholder="Tên vật tư mới..."
                            className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-[11px] font-bold"
                          />
                          <select
                            value={line.createNewMaterialGroup || 'phu_kien'}
                            onChange={(e) =>
                              updateBillLine(line.lineKey, {
                                createNewMaterialGroup: e.target.value as MaterialGroup,
                              })
                            }
                            className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-[11px] font-bold"
                          >
                            {(Object.keys(MATERIAL_GROUP_LABELS) as MaterialGroup[]).map((g) => (
                              <option key={g} value={g}>
                                {MATERIAL_GROUP_LABELS[g]}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-0.5 block text-[10px] text-slate-500">Số lượng</label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            value={line.quantity}
                            onChange={(e) =>
                              updateBillLine(line.lineKey, {
                                quantity: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-center text-xs font-black"
                          />
                        </div>
                        <div>
                          <label className="mb-0.5 block text-[10px] text-slate-500">Đơn giá (đ)</label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            value={line.unitCost}
                            onChange={(e) =>
                              updateBillLine(line.lineKey, {
                                unitCost: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                            className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-right text-xs font-bold"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={savingBill}
                  onClick={() => void handleConfirmSaveBill()}
                  className="flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700 disabled:opacity-60"
                >
                  <Check className="h-4 w-4" />
                  {savingBill
                    ? 'Đang lưu phiếu nhập...'
                    : `Xác nhận nhập kho (${formatMoney(billPreview.computedLinesTotal)}) & Lưu bí danh`}
                </button>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 3: ĐỌC TIN KHÁCH ZALO (DÁN CHỮ HOẶC NHIỀU ẢNH CHAT)           */}
        {/* ================================================================= */}
        {tab === 'chat' && (
          <div className="space-y-3">
            <textarea
              rows={3}
              value={chatText}
              onChange={(e) => setChatText(e.target.value)}
              placeholder="Dán đoạn tin nhắn khách gửi trên Zalo vào đây..."
              className="w-full rounded-2xl border border-slate-300 p-3 text-xs leading-relaxed"
            />

            <input
              ref={chatImgInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => void handlePickChatScreenshots(e)}
              className="hidden"
            />

            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => chatImgInputRef.current?.click()}
                className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold text-slate-700"
              >
                <Camera className="h-4 w-4" />
                Ảnh chat Zalo ({chatImages.length})
              </button>
              <button
                type="button"
                disabled={busy || !availChat.available}
                onClick={() => void handleAnalyzeCustomerChat()}
                className={`flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
                  availChat.available
                    ? 'bg-violet-600 text-white active:bg-violet-700'
                    : 'bg-slate-200 text-slate-400'
                }`}
              >
                <Sparkles className="h-4 w-4" />
                Phân tích & Gợi ý
              </button>
            </div>

            {chatResult && (
              <div className="space-y-3 rounded-3xl border border-violet-200 bg-violet-50/40 p-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-lg bg-violet-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                    {CHAT_INTENT_LABELS[chatResult.intent]}
                  </span>
                  {chatResult.matchedLabel ? (
                    <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-800">
                      Khớp sổ: {chatResult.matchedLabel}
                    </span>
                  ) : (
                    <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                      Khách mới chưa có trong sổ
                    </span>
                  )}
                </div>

                <p className="font-bold text-slate-900">{chatResult.summary}</p>

                {/* Lưu khách mới có ô "Khách từ đâu?" nếu chưa khớp sổ */}
                {!chatResult.matchedContactId && (
                  <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-2.5 space-y-2">
                    <div className="text-[11px] font-extrabold text-amber-950">
                      Lưu nhanh khách mới ({chatResult.customerName || 'Chưa rõ tên'}
                      {chatResult.phone ? ` • ${chatResult.phone}` : ''})
                    </div>
                    <div className="flex gap-1.5">
                      <select
                        value={newChatCustSource}
                        onChange={(e) => setNewChatCustSource(e.target.value as CustomerSource)}
                        className="h-9 flex-1 rounded-xl border border-amber-300 bg-white px-2 text-xs font-bold"
                      >
                        {ALL_SOURCES.map((s) => (
                          <option key={s} value={s}>
                            Khách từ đâu: {SOURCE_LABELS[s]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleSaveNewCustomerFromChat()}
                        className="flex h-9 shrink-0 items-center gap-1 rounded-xl bg-amber-600 px-3 text-xs font-extrabold text-white"
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        Lưu khách
                      </button>
                    </div>
                  </div>
                )}

                {/* Hành động 1 chạm */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenQuickJob({
                        apartmentId: chatResult.matchedApartmentId,
                        contactId: chatResult.matchedContactId,
                        status: 'hen',
                        scheduledDate: chatResult.requestedDateISO,
                        scheduledTime: chatResult.requestedTimeHHmm,
                        serviceTypes: chatResult.requestedService ? [chatResult.requestedService] : ['thay_loi'],
                        notes: chatResult.summary,
                        newProject: !chatResult.matchedApartmentId ? chatResult.project : undefined,
                        newUnitCode: !chatResult.matchedApartmentId ? chatResult.unitCode : undefined,
                        newCustomerName: !chatResult.matchedApartmentId ? chatResult.customerName : undefined,
                        newPhone: !chatResult.matchedApartmentId ? chatResult.phone : undefined,
                        newSource: !chatResult.matchedApartmentId ? newChatCustSource : undefined,
                      });
                    }}
                    className="flex h-10 items-center justify-center gap-1 rounded-xl bg-sky-600 font-extrabold text-white"
                  >
                    <CalendarPlus className="h-3.5 w-3.5" />
                    Tạo lịch hẹn
                  </button>

                  {chatResult.intent === 'hoi_mua_may' ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenMachineConsult();
                      }}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl bg-emerald-600 font-extrabold text-white"
                    >
                      <Store className="h-3.5 w-3.5" />
                      Mở Tư vấn máy
                    </button>
                  ) : chatResult.intent === 'bao_hong' && onOpenTroubleshooter ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTroubleshooter({
                          apartmentId: chatResult.matchedApartmentId,
                          description: chatResult.summary,
                        });
                      }}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl bg-amber-500 font-extrabold text-white"
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      Chẩn đoán sự cố
                    </button>
                  ) : onOpenQuickInquiry && chatResult.intent === 'hoi_gia' ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenQuickInquiry({
                          customerName: chatResult.customerName,
                          phone: chatResult.phone,
                          areaOrBuilding: chatResult.project,
                          unitCodeHint: chatResult.unitCode,
                          interestType:
                            chatResult.requestedService === 'lap_dat'
                              ? 'may_moi'
                              : chatResult.requestedService === 'sua_chua'
                                ? 'sua_chua'
                                : chatResult.requestedService === 'thay_loi'
                                  ? 'thay_loi'
                                  : 'khac',
                          interestLabel: chatResult.summary,
                          notes: chatResult.summary,
                          sourceKind: 'khac',
                          customerSource: !chatResult.matchedApartmentId ? newChatCustSource : undefined,
                        });
                      }}
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-amber-500 font-extrabold text-white active:bg-amber-600"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Lưu Sổ hỏi giá
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenQuickJob({
                          apartmentId: chatResult.matchedApartmentId,
                          contactId: chatResult.matchedContactId,
                          status: 'da_bao_gia',
                          serviceTypes: chatResult.requestedService ? [chatResult.requestedService] : ['thay_loi'],
                          notes: chatResult.summary,
                          newProject: !chatResult.matchedApartmentId ? chatResult.project : undefined,
                          newUnitCode: !chatResult.matchedApartmentId ? chatResult.unitCode : undefined,
                          newCustomerName: !chatResult.matchedApartmentId ? chatResult.customerName : undefined,
                          newPhone: !chatResult.matchedApartmentId ? chatResult.phone : undefined,
                          newSource: !chatResult.matchedApartmentId ? newChatCustSource : undefined,
                        });
                      }}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl bg-emerald-600 font-extrabold text-white"
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      Tạo việc ngay
                    </button>
                  )}
                </div>

                {onOpenQuickInquiry && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenQuickInquiry({
                        customerName: chatResult.customerName,
                        phone: chatResult.phone,
                        areaOrBuilding: chatResult.project,
                        unitCodeHint: chatResult.unitCode,
                        interestType:
                          chatResult.intent === 'hoi_mua_may' || chatResult.requestedService === 'lap_dat'
                            ? 'may_moi'
                            : chatResult.requestedService === 'sua_chua'
                              ? 'sua_chua'
                              : chatResult.requestedService === 'thay_loi'
                                ? 'thay_loi'
                                : 'khac',
                        interestLabel: chatResult.summary,
                        notes: chatResult.summary,
                        sourceKind: 'khac',
                        customerSource: !chatResult.matchedApartmentId ? newChatCustSource : undefined,
                      });
                    }}
                    className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 text-xs font-extrabold text-amber-900 active:bg-amber-100"
                  >
                    <MessageCircle className="h-4 w-4 text-amber-700" />
                    Lưu vào Sổ khách hỏi giá (không tạo căn hộ)
                  </button>
                )}

                {/* 2-3 Câu trả lời gợi ý (đã kiểm giá thật!) */}
                <div className="space-y-2 pt-1">
                  <div className="text-[11px] font-extrabold uppercase tracking-wide text-slate-500">
                    Gợi ý câu trả lời ({chatResult.replies.length})
                  </div>
                  {chatResult.replies.map((rep, idx) => (
                    <div
                      key={idx}
                      className={`rounded-2xl border bg-white p-3 space-y-2 ${
                        rep.unverifiedPrices.length > 0 ? 'border-amber-400 bg-amber-50/40' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-extrabold text-sky-800">{rep.label}</span>
                        {rep.unverifiedPrices.length > 0 && (
                          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-950">
                            ⚠ Kiểm lại giá: {rep.unverifiedPrices.map(formatMoney).join(', ')}
                          </span>
                        )}
                      </div>
                      {(rep.removedPrivacyItems?.length ?? 0) > 0 && (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900">
                          Đã tự lọc thông tin khách khác (SĐT/tên) khỏi gợi ý — kiểm tra lại trước khi gửi.
                        </div>
                      )}
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
                        {rep.text}
                      </p>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyToClipboard(rep.text);
                            onNotify(ok ? 'Đã chép câu trả lời!' : 'Không thể chép.');
                          }}
                          className="flex h-9 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 font-bold text-slate-700"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Chép
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const ct = chatResult.matchedContactId
                              ? contacts.find((c) => c.id === chatResult.matchedContactId)
                              : undefined;
                            const apt = chatResult.matchedApartmentId
                              ? apartments.find((a) => a.id === chatResult.matchedApartmentId)
                              : undefined;
                            setReplyMessageSheet({
                              contact: ct,
                              apartment: apt,
                              initialMessage: rep.text,
                              subtitle: `Trả lời ${chatResult.customerName || 'khách'}`,
                            });
                          }}
                          className="flex h-9 items-center justify-center gap-1 rounded-xl bg-sky-600 font-extrabold text-white"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          Mở Zalo
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 4: CHỤP TEM MÁY / LÕI LỌC                                     */}
        {/* ================================================================= */}
        {tab === 'label' && (
          <div className="space-y-3">
            <input
              ref={labelInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => void handlePickLabelImage(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy || !availLabel.available}
              onClick={() => labelInputRef.current?.click()}
              className={`flex h-14 w-full items-center justify-center gap-2 rounded-2xl text-sm font-extrabold ${
                availLabel.available
                  ? 'bg-sky-600 text-white active:bg-sky-700'
                  : 'bg-slate-200 text-slate-400'
              }`}
            >
              <ScanLine className="h-5 w-5" />
              Chụp ảnh tem máy / nhãn lõi lọc
            </button>

            {labelResult && (
              <div className="rounded-3xl border border-sky-200 bg-sky-50/50 p-3.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-lg bg-sky-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                    {labelResult.subject === 'filter_core' ? 'Lõi lọc / Vật tư' : 'Tem máy lọc nước'}
                  </span>
                  {labelResult.matchedPresetModel && (
                    <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-800">
                      Khớp model: {labelResult.matchedPresetModel}
                    </span>
                  )}
                  {labelResult.matchedMaterialId && (
                    <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-800">
                      Khớp vật tư trong Kho ✓
                    </span>
                  )}
                </div>

                <div className="rounded-2xl bg-white p-3 space-y-1 border border-slate-200">
                  {labelResult.brand && (
                    <div>
                      Hãng: <strong>{labelResult.brand}</strong>
                    </div>
                  )}
                  {labelResult.model && (
                    <div>
                      Model: <strong className="text-sky-700">{labelResult.model}</strong>
                    </div>
                  )}
                  {labelResult.machineType && (
                    <div>
                      Loại máy: <strong>{MACHINE_TYPE_LABEL_MAP[labelResult.machineType]}</strong>
                    </div>
                  )}
                  {labelResult.coreCount && (
                    <div>
                      Số lõi: <strong>{labelResult.coreCount} lõi</strong>
                    </div>
                  )}
                  {labelResult.manufactureDate && (
                    <div>
                      Ngày SX / lắp: <strong>{labelResult.manufactureDate}</strong>
                    </div>
                  )}
                  {labelResult.filterName && (
                    <div>
                      Tên lõi: <strong>{labelResult.filterName}</strong>
                    </div>
                  )}
                  {labelResult.notes && <div className="text-slate-500">{labelResult.notes}</div>}
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    const summary = [
                      labelResult.brand,
                      labelResult.model || labelResult.filterName,
                      labelResult.machineType ? MACHINE_TYPE_LABEL_MAP[labelResult.machineType] : '',
                      labelResult.coreCount ? `${labelResult.coreCount} lõi` : '',
                      labelResult.manufactureDate ? `SX ${labelResult.manufactureDate}` : '',
                    ]
                      .filter(Boolean)
                      .join(' • ');
                    await copyToClipboard(summary);
                    onNotify('Đã chép thông tin tem máy! Bạn cũng có thể bấm nút "Chụp tem (AI)" trực tiếp trong màn Sửa máy của từng căn.');
                  }}
                  className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-sky-600 font-extrabold text-white"
                >
                  <FileText className="h-4 w-4" />
                  Chép thông số đọc được
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sheet Nhắn 2 chạm khi mở từ Gợi ý trả lời tin khách */}
      {replyMessageSheet && (
        <MessageSheet
          contact={replyMessageSheet.contact}
          apartment={replyMessageSheet.apartment}
          titleSubtitle={replyMessageSheet.subtitle}
          initialMessage={replyMessageSheet.initialMessage}
          templates={templates}
          packages={packages}
          materials={materials}
          onClose={() => setReplyMessageSheet(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
