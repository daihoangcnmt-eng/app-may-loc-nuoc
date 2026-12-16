export type ContactRole = 'chu_nha' | 'khach_thue' | 'chua_ro';

export type CustomerSource =
  | 'quang_cao_zalo'
  | 'quang_cao_fb'
  | 'zalo_tu_nhan'
  | 'fb_tu_nhan'
  | 'nguoi_gioi_thieu'
  | 'zalo_chua_ro'
  | 'fb_chua_ro'
  | 'khac';

export type ServiceType =
  | 'thay_loi'
  | 'sua_chua'
  | 'lap_dat'
  | 'tu_van'
  | 'bao_hanh';

export type JobStatus =
  | 'moi_lien_he'
  | 'da_bao_gia'
  | 'hen'
  | 'da_xong'
  | 'doi_phan_hoi'
  | 'khong_phan_hoi'
  | 'huy';

export type MaterialGroup =
  | 'loi_tho'
  | 'loi_ro'
  | 'cum_chuc_nang'
  | 'phu_kien'
  | 'may';

export type CoreGroup = 'loi_tho' | 'cum_chuc_nang' | 'loi_ro';

export type DatePrecision = 'exact' | 'month' | 'year';

export interface ApproxDate {
  /** ISO YYYY-MM-DD (giữa kỳ nếu là tháng hoặc năm) */
  isoDate: string;
  precision: DatePrecision;
  /** Chuỗi gốc người dùng nhập, ví dụ "khoảng 2023" hoặc "05/2024" */
  label?: string;
}

export interface OccupancyRecord {
  contactId: string;
  role: ContactRole;
  fromDate?: string;
  toDate?: string;
  isCurrent: boolean;
  note?: string;
}

export interface SyncMeta {
  /** Thời điểm sửa đổi gần nhất theo UTC ISO (dùng để gộp LWW giữa các máy) */
  updatedAt?: string;
  /** ID thiết bị thực hiện lần sửa gần nhất */
  deviceId?: string;
  /** Xóa mềm (tombstone) để đồng bộ thao tác xóa sang máy khác */
  deleted?: boolean;
}

export type CustomerTag =
  | 'cham_thanh_toan'
  | 'canh_bao_tds'
  | 'tiem_nang_mua_may'
  | 'chu_nhieu_can'
  | 'khach_moi'
  | 'khach_so_gia';

/** Bao gồm cả mã nhãn cũ trước Chặng 7A.2 để giữ nguyên dữ liệu thô trong DB/Sync không lỗi */
export type LegacyCustomerTag =
  | CustomerTag
  | 'khach_quen'
  | 'khach_thue_hay_doi'
  | 'hay_gioi_thieu'
  | 'may_can_thay_mang'
  | 'loi_khoang_het';

export interface Apartment extends SyncMeta {
  id: string;
  project: string;
  unitCode: string;
  normalizedUnitCode: string;
  detailAddress: string;
  mapsLink?: string;
  ownerContactId?: string;
  currentTenantContactId?: string;
  occupancyHistory: OccupancyRecord[];
  defaultReferrerId?: string;
  notes?: string;
  /** Nhãn phân loại thủ công nội bộ (Tiềm năng mua máy, Khách so giá; giữ nguyên dữ liệu thô cũ nếu có) */
  manualTags?: LegacyCustomerTag[];
  /** Trường lịch sử nhãn gỡ tay trước Chặng 7A.2 (giữ nguyên trong DB, không còn khóa nhãn tự động) */
  removedAutoTags?: LegacyCustomerTag[];
  /** Trường lịch sử nhãn AI lô trước Chặng 7A.2 (giữ nguyên trong DB, ngừng hiển thị) */
  aiTags?: LegacyCustomerTag[];
  createdAt: string;
  updatedAt: string;
}

export interface ReminderTrack {
  /** Số lần đã nhắc trong đợt hiện tại (0, 1, 2) */
  remindCount: number;
  firstRemindedAt?: string;
  lastRemindedAt?: string;
  /** Hoãn nhắc tới ngày ISO YYYY-MM-DD */
  snoozedUntil?: string;
  /** Đã dừng nhắc cho mốc dueDate hiện tại */
  stoppedForDueDate?: string;
  stoppedReason?: 'khong_phan_hoi' | 'khong_nhu_cau' | 'da_hen';
  stoppedAt?: string;
}

export type ReminderCycleStage =
  | 'chua_nhac'
  | 'da_nhac_1'
  | 'can_nhac_2'
  | 'da_nhac_2'
  | 'hoan'
  | 'da_dung'
  | 'ket_thuc';

export interface ReminderCycle extends SyncMeta {
  /** Khóa duy nhất theo máy + nhóm lõi: `${machineId}__${coreGroup}` */
  id: string;
  machineId: string;
  apartmentId: string;
  coreGroup: CoreGroup;
  /** Mốc ngày đến hạn (ISO YYYY-MM-DD) của đợt nhắc này */
  forDueDate: string;
  remindCount: number;
  firstRemindedAt?: string;
  lastRemindedAt?: string;
  snoozedUntil?: string;
  stoppedReason?: 'khong_phan_hoi' | 'khong_nhu_cau' | 'da_hen' | 'da_xong';
  stoppedAt?: string;
  updatedAt: string;
}

export type MachineType =
  | 'ro_de_gam'
  | 'ro_co_tu'
  | 'nong_nguoi'
  | 'nong_lanh'
  | 'ion_kiem'
  | 'nano_uf'
  | 'loc_tong'
  | 'khac';

/** @deprecated Chỉ giữ để đọc & migrate dữ liệu 6B.1 sang 3 ô đo TDS độc lập (Chặng 6B.2) */
export type TdsPoint = 'sau_mang_ro' | 'voi_cuoi' | 'khong_ro';

/** Khóa 3 ô đo TDS chuẩn (Chặng 6B.2 — luôn đúng thứ tự: Nước cấp → Nước sau lõi RO → Nước sau cụm lõi chức năng) */
export type TdsFieldKey = 'tdsFeed' | 'tdsAfterRo' | 'tdsAfterFunctional';

/** Cấu hình vật tư mặc định khi thay lõi (Chặng 6B.2 — đồng bộ 2 máy qua sharedSettings) */
export interface DefaultCoreMaterialConfig {
  /** ID vật tư mặc định cho "Thay 3 lõi thô" (undefined = tự khớp danh mục, '' = bỏ trống không điền sẵn) */
  loiThoMaterialId?: string;
  /** ID vật tư mặc định cho "Thay lõi RO" (undefined = tự khớp danh mục, '' = bỏ trống không điền sẵn) */
  loiRoMaterialId?: string;
  /** Ghi đè số lượng nếu cần; bỏ trống = tự suy theo đơn vị (bộ = 1, cái/lõi = 3 cho lõi thô; RO = 1) */
  loiThoQty?: number;
  loiRoQty?: number;
}

export interface Machine extends SyncMeta {
  id: string;
  apartmentId: string;
  brand: string;
  machineType?: MachineType;
  model: string;
  coreCount?: number;
  purchaseDate?: ApproxDate;
  purchaseNote?: string;
  warrantyStatus?: string;
  /** Chu kỳ thay lõi riêng của máy này (nếu bán từ danh mục máy có chu kỳ riêng) */
  coreMonths?: Partial<Record<CoreGroup, number>>;
  /** Liên kết tới mẫu máy trong danh mục máy bán (nếu lắp qua mình) */
  machineProductId?: string;
  externalLastReplaced?: Partial<Record<CoreGroup, ApproxDate>>;
  reminderTracks?: Partial<Record<CoreGroup, ReminderTrack>>;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Contact extends SyncMeta {
  id: string;
  name: string;
  phone?: string;
  zaloName?: string;
  facebookName?: string;
  source: CustomerSource;
  /** Nhóm đăng bài mang khách này về (Chặng 6D) */
  sourceGroupId?: string;
  sourceGroupName?: string;
  role: ContactRole;
  referrerId?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface JobItem {
  materialId?: string;
  name: string;
  group: MaterialGroup;
  quantity: number;
  importPrice: number;
  refPrice: number;
  missingImportPrice?: boolean;
}

export type ReviewFlag =
  | 'thieu_stt'
  | 'ngay_bat_thuong'
  | 'xong_thieu_loi'
  | 'thieu_gia_nhap'
  | 'bao_gia_dang_chu'
  | 'chua_xong_co_tien'
  | 'true_thieu_hoa_hong'
  | 'nghi_nguoi_gioi_thieu';

export type PaymentStatus =
  | 'chua_thu'
  | 'da_thu_tien_mat'
  | 'da_chuyen_khoan'
  | 'thu_mot_phan';

export type PaymentMethod = 'tien_mat' | 'chuyen_khoan';
export type PaymentSource = 'manual' | 'ai_receipt';

/** Một lần thu tiền của công việc (Chặng 6B.1: hỗ trợ thu một phần nhiều lần, gộp theo id khi đồng bộ 2 máy) */
export interface PaymentEntry extends SyncMeta {
  id: string;
  amount: number;
  date: string; // ISO YYYY-MM-DD
  method: PaymentMethod;
  source: PaymentSource;
  note?: string;
  /** ID dấu vết biên lai (nếu ghi từ AI đọc ảnh chuyển khoản) */
  receiptFingerprintId?: string;
  createdAt?: string;
}

/** Dấu vết biên lai chuyển khoản đã khớp (chống AI xác nhận trùng 1 biên lai 2 lần giữa 2 máy) */
export interface BankReceiptFingerprint extends SyncMeta {
  id: string;
  referenceCode?: string;
  imageHash?: string;
  amount: number;
  transferDateISO?: string;
  transferTimeHHmm?: string;
  senderName?: string;
  content?: string;
  /** Danh sách ID các việc đã được ghi nhận từ biên lai này */
  jobIds: string[];
  /** Tóm tắt hiển thị khi cảnh báo trùng (vd: "A1203 – Nguyễn Văn A (12/12/2026)") */
  jobSummary: string;
  createdAt: string;
}

/** Đếm số tin gửi hàng loạt theo từng ngày & thiết bị (Chặng 6B.1: tổng 2 máy không vượt giới hạn/ngày) */
export interface DailyBatchSendCount extends SyncMeta {
  /** Khóa duy nhất `${dateISO}__${deviceId}` */
  id: string;
  dateISO: string; // YYYY-MM-DD (giờ VN)
  deviceId: string;
  count: number;
}

export interface BankAccountConfig {
  bankBin: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
}

export interface Job extends SyncMeta {
  id: string;
  stt?: number;
  contactDate?: string; // ISO YYYY-MM-DD
  executionDate?: string; // ISO YYYY-MM-DD
  scheduledDate?: string; // ISO YYYY-MM-DD
  /** Giờ bắt đầu hẹn dạng HH:mm (ví dụ "09:00") */
  scheduledTime?: string;
  /** Thời lượng dự kiến (phút) */
  durationMinutes?: number;
  apartmentId: string;
  machineId?: string;
  contactId: string;
  serviceTypes: ServiceType[];
  items: JobItem[];
  packageId?: string;
  quotedPrice?: number;
  quotedNote?: string;
  /** Giữ nguyên tổng vốn từ Excel nếu nhập từ dữ liệu cũ */
  useCostOverride?: boolean;
  totalCost: number;
  totalRefPrice: number;
  collectedAmount: number;
  referrerId?: string;
  suggestedReferrerName?: string;
  commissionAmount: number;
  commissionStatus?: 'chua_tra' | 'da_tra';
  commissionPaidDate?: string;
  profit: number;
  status: JobStatus;
  coreGroupsReplaced: CoreGroup[];
  notes?: string;
  reviewFlags?: ReviewFlag[];
  dismissedReviewFlags?: ReviewFlag[];
  sourceRowNumber?: number;
  importedFromExcel?: boolean;
  /** Đánh dấu việc đã tham gia tự trừ/hoàn kho từ Chặng 5 (việc cũ từ Excel chưa bật thì không trừ ngược) */
  inventoryTracked?: boolean;
  /** Mẫu máy bán được chọn khi tạo việc bán / lắp đặt máy mới (Chặng 5b) */
  soldMachineProductId?: string;
  /** ID máy đã tự động gắn vào căn hộ khi hoàn thành việc bán máy (tránh tạo trùng khi lưu lại) */
  soldMachineCreatedId?: string;
  /** Trạng thái thanh toán (Chặng 6B). Việc cũ từ Excel không có trường này mặc định tính là Đã thu */
  paymentStatus?: PaymentStatus;
  /** Lịch sử các lần thu tiền (Chặng 6B.1: nguồn chính tính tổng đã thu & trạng thái; đồng bộ gộp theo id từng lần) */
  payments?: PaymentEntry[];
  /** Số tiền khách đã trả thực tế (cache từ payments; mặc định = collectedAmount nếu việc cũ đã thu đủ) */
  paidAmount?: number;
  /** Ngày nhận tiền gần nhất (YYYY-MM-DD) */
  paidDate?: string;
  /** Ghi chú thanh toán / mã tham chiếu CK */
  paymentNote?: string;
  /** Chỉ số TDS 3 điểm đo chuẩn (Chặng 6B.2 — thứ tự: 1. Nước cấp, 2. Nước sau lõi RO, 3. Nước sau cụm lõi chức năng) */
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  /** Cờ "dữ liệu cũ, không chắc điểm đo" (sinh ra khi migrate dữ liệu 6B.1 có tdsPoint='khong_ro'/trống) */
  tdsLegacyUncertainPoint?: boolean;
  /** @deprecated Trường cũ trước 6B.2 (chỉ giữ để đọc & migrate dữ liệu cũ / bản đồng bộ cũ) */
  tdsIn?: number;
  /** @deprecated Trường cũ trước 6B.2 */
  tdsOut?: number;
  /** @deprecated Trường cũ của 6B.1 (đã bỏ, thay bằng 3 ô đo độc lập ở 6B.2) */
  tdsPoint?: TdsPoint;
  /** Triệu chứng khách báo hỏng (dùng cho Chẩn đoán sự cố & Sổ tay sự cố) */
  symptoms?: string[];
  /** Nguyên nhân thực tế khi đóng việc sửa chữa */
  actualCause?: string;
  /** Kết quả kiểm tra đã xác nhận tại máy để in trên Phiếu dịch vụ gửi khách (Chặng 6F — tùy chọn, không index) */
  inspectionFindings?: string[];
  /** Danh sách ID vật tư gợi ý cần mang khi đi sửa chữa */
  suggestedMaterialIds?: string[];
  /** Thời hạn/ghi chú bảo hành hiển thị trên Phiếu dịch vụ */
  warrantyText?: string;
  /** Thời điểm đã gửi tin cảm ơn sau khi làm xong 1–2 ngày (Chặng 6C) */
  thankYouSentAt?: string;
  /** Cờ đánh dấu việc được tạo từ Hàng chờ Nhập bù việc cũ (Chặng 6C.2): mặc định đã thu, không trừ kho, không tin cảm ơn, không Chậm thanh toán */
  isBackfill?: boolean;
  /** Nhóm đăng bài mang khách/việc này về (Chặng 6D) */
  sourceGroupId?: string;
  sourceGroupName?: string;
  createdAt: string;
  updatedAt: string;
}

export type BackfillSourceType = 'photo' | 'zalo' | 'bank';
export type BackfillDraftStatus = 'pending' | 'saved' | 'skipped';
/** Nguồn xác định loại việc trên nháp nhập bù: "tôi chọn" / "AI đọc" / "trống" */
export type BackfillServiceSource = 'manual' | 'ai' | 'empty';

export interface BackfillPhotoAttachment {
  id: string;
  fileName: string;
  takenAtISO?: string;
  takenDateISO: string; // YYYY-MM-DD
  takenTimeHHmm?: string;
  dateUncertain: boolean;
  /** Ảnh nén <= 300KB (chỉ lưu cục bộ trong bảng backfillDrafts) */
  blob?: Blob;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  category?: JobPhotoCategory;
}

export interface BackfillBankTransaction {
  id: string;
  dateISO: string; // YYYY-MM-DD
  amount: number;
  content: string;
  senderName?: string;
  referenceCode?: string;
}

/** Nháp trong Hàng chờ Nhập bù việc cũ (Chặng 6C.2 — CHỈ lưu cục bộ trên máy đang nhập, KHÔNG đồng bộ) */
export interface BackfillDraft {
  id: string;
  sources: BackfillSourceType[];
  status: BackfillDraftStatus;
  /** Ngày thi công dự kiến YYYY-MM-DD */
  dateISO?: string;
  dateUncertain: boolean;
  /** Khớp căn / khách hiện có hoặc thông tin trích xuất chờ tạo căn */
  matchedApartmentId?: string;
  matchedMachineId?: string;
  matchedContactId?: string;
  project?: string;
  unitCode?: string;
  normalizedUnitCode?: string;
  customerName?: string;
  customerPhone?: string;
  customerRole?: ContactRole;
  /** Thông tin thiết bị / TDS trích xuất (tùy chọn từ AI ảnh) */
  machineBrand?: string;
  machineModel?: string;
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  /** Công việc & vật tư */
  serviceTypes: ServiceType[];
  /** Nguồn loại việc: 'manual' (tôi chọn) | 'ai' (AI đọc chưa xác nhận) | 'empty' (chưa có căn cứ) */
  serviceTypeSource?: BackfillServiceSource;
  coreGroupsReplaced: CoreGroup[];
  items: JobItem[];
  collectedAmount: number;
  /** Thanh toán mặc định cho việc nhập bù (có thể đổi tay) */
  paymentStatus: PaymentStatus;
  paidDate?: string;
  paymentNote?: string;
  /** Công tắc trừ kho cho việc nhập bù này (mặc định false) */
  deductInventory: boolean;
  /** Đính kèm tối đa 2 ảnh vào việc thật khi Lưu (mặc định true nếu có ảnh) */
  attachPhotos: boolean;
  photos: BackfillPhotoAttachment[];
  /** Giao dịch ngân hàng khớp (nếu có nguồn bank) */
  bankTransaction?: BackfillBankTransaction;
  /** Thông tin trích từ Zalo (nếu có nguồn zalo) */
  zaloSummary?: string;
  /** Người giới thiệu (nếu căn/việc có gắn -> hiện cảnh báo kiểm tra trước khi đối soát) */
  referrerId?: string;
  notes?: string;
  /** Cờ phát hiện có thể đã nhập trùng với việc đã có (kể cả việc đồng bộ từ máy kia) */
  possibleDuplicate?: boolean;
  duplicateJobId?: string;
  duplicateReason?: string;
  /** Đã chạy AI đọc nội dung ảnh chưa */
  aiPhotoAnalyzed?: boolean;
  savedJobId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Material extends SyncMeta {
  id: string;
  name: string;
  group: MaterialGroup;
  /** Đơn vị tính (bộ, cái, lõi, mét...) */
  unit?: string;
  /** Mức tồn tối thiểu riêng của vật tư (để trống dùng mặc định trong Cài đặt) */
  minStock?: number;
  importPrice: number;
  refPrice: number;
  missingImportPrice?: boolean;
  notes?: string;
  active: boolean;
}

export interface PackageComponent {
  materialId: string;
  quantity: number;
}

export interface ServicePackage extends SyncMeta {
  id: string;
  name: string;
  price: number;
  targetRole: 'chu_nha' | 'khach_thue' | 'tat_ca';
  isFullSet: boolean;
  defaultMaterialIds: string[];
  /** Thành phần vật tư kèm số lượng cụ thể (Chặng 5) */
  components?: PackageComponent[];
  description?: string;
  active: boolean;
}

export interface Referrer extends SyncMeta {
  id: string;
  name: string;
  phone?: string;
  zaloName?: string;
  customCommissionType: 'default' | 'fixed' | 'percent';
  customCommissionValue?: number;
  notes?: string;
  createdAt: string;
}

export type DefaultTemplateKey =
  | 'nhac_chu_nha'
  | 'nhac_khach_thue'
  | 'nhac_chu_nha_can_cho_thue'
  | 'bao_gia'
  | 'khach_moi_chuyen_den'
  | 'xac_nhan_lich_hen'
  | 'bao_gia_may'
  | 'nhac_thanh_toan';

export interface MessageTemplate extends SyncMeta {
  id: string;
  key: DefaultTemplateKey | 'tuy_chinh' | string;
  title: string;
  description: string;
  body: string;
  /** Thứ tự hiển thị (nhỏ lên trước) */
  sortOrder?: number;
  /** Mẫu tự tạo bởi người dùng (không bị xóa khi bấm Khôi phục mẫu mặc định) */
  isCustom?: boolean;
}

export type JobPhotoCategory = 'truoc' | 'sau' | 'loi_cu' | 'tem_may' | 'phieu_dich_vu' | 'khac';

export interface JobPhoto extends SyncMeta {
  id: string;
  jobId?: string;
  machineId?: string;
  apartmentId: string;
  category: JobPhotoCategory;
  /** Có thể tạm trống nếu metadata vừa đồng bộ từ máy khác về và chưa tải file ảnh từ Drive */
  blob?: Blob;
  /** Đã đẩy file photo-<id>.jpg lên Drive */
  driveUploaded?: boolean;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  takenAt: string; // ISO datetime
  note?: string;
}

export type DayOfWeekKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface DayWorkingHours {
  enabled: boolean;
  start: string; // HH:mm
  end: string; // HH:mm
}

export type CalendarOpenMethod = 'K1' | 'K2' | 'K3';

export interface NotebookEntry extends SyncMeta {
  id: string;
  title: string;
  content: string;
  /** Ghim mục quan trọng lên đầu danh sách Sổ tay */
  pinned?: boolean;
  createdAt?: string;
  updatedAt: string;
}

export interface InventoryItem extends SyncMeta {
  id: string;
  materialId?: string;
  name: string;
  quantity: number;
  unit: string;
  minStock?: number;
  recordedDate?: string;
}

export type StockMovementType =
  | 'dau-ky'
  | 'nhap'
  | 'xuat'
  | 'hoan'
  | 'dieu-chinh'
  | 'kiem-ke';

export interface StockMovement extends SyncMeta {
  id: string;
  materialId: string;
  type: StockMovementType;
  /** Số lượng dương cho dau-ky/nhap/xuat/hoan; với dieu-chinh/kiem-ke có thể dương (+) hoặc âm (-) theo chênh lệch thực tế */
  quantity: number;
  unitCost: number;
  date: string; // ISO YYYY-MM-DD
  jobId?: string;
  receiptId?: string;
  /** Mã phiên kiểm kho (Chặng 6C.3) nếu là dòng chuyển động loại 'kiem-ke' */
  auditId?: string;
  supplier?: string;
  note?: string;
  createdAt?: string;
}

export type StockAuditReason =
  | 'dung_chua_ghi'
  | 'nhap_chua_ghi'
  | 'hong_bao_hanh'
  | 'cho_tang'
  | 'khong_ro';

export interface StockAuditItem {
  materialId: string;
  materialName: string;
  unit: string;
  /** Số tồn theo app tại thời điểm kiểm kho (trước phát sinh đồng thời từ máy kia) */
  appQty: number;
  /** Số đếm thực tế (hoặc giữ số app nếu người kiểm chọn giữ nguyên món chưa đếm) */
  countedQty: number;
  /** Chuyển động máy kia tạo sau lúc bắt đầu phiên kiểm kho, cộng/trừ tiếp lên số đếm */
  concurrentDelta?: number;
  /** Mốc chuẩn chốt cuối cùng = countedQty + (concurrentDelta ?? 0) */
  finalBaselineQty: number;
  /** Chênh lệch = countedQty - appQty (âm = thiếu, dương = thừa) */
  diff: number;
  unitCost: number;
  /** Giá trị chênh lệch theo giá vốn = Math.round(diff * unitCost) */
  diffValue: number;
  reason?: StockAuditReason;
  note?: string;
  /** Đã đếm thực tế / bấm Khớp hay chưa (false nếu chưa đếm và chọn giữ nguyên số app) */
  counted: boolean;
}

/** Bản Kiểm kho hàng tháng đã chốt làm MỐC CHUẨN tồn kho (đồng bộ 2 máy — Chặng 6C.3) */
export interface StockAudit extends SyncMeta {
  id: string;
  /** Tháng kiểm kho YYYY-MM (theo auditDate) */
  monthKey: string;
  /** Ngày kiểm kho YYYY-MM-DD */
  auditDate: string;
  /** Thời điểm bắt đầu phiên kiểm kho (ISO UTC) — dùng bắt chuyển động máy kia trong lúc đang đếm */
  startedAt: string;
  /** Thời điểm chốt mốc chuẩn (ISO UTC) — mọi phát sinh sau mốc này mới cộng/trừ vào tồn */
  completedAt: string;
  deviceName?: string;
  items: StockAuditItem[];
  discrepantCount: number;
  totalShortageQty: number;
  totalSurplusQty: number;
  /** Tổng giá trị thiếu theo giá vốn (số dương) — dùng cho "Hao hụt theo tháng" */
  totalShortageValue: number;
  /** Tổng giá trị thừa theo giá vốn (số dương) */
  totalSurplusValue: number;
  /** Chênh lệch giá trị ròng = totalSurplusValue - totalShortageValue */
  netDiffValue: number;
  uncountedKeptAppQty: boolean;
  uncountedCount: number;
  concurrentMovementsCount?: number;
  concurrentSummary?: string[];
  /** Cờ Mốc ban đầu (lần kiểm kho đầu tiên sửa số liệu cũ từ Excel): vẫn làm mốc chuẩn tính tồn nhưng KHÔNG tính vào Hao hụt theo tháng / AI nhận xét kho */
  isInitialBaseline?: boolean;
  note?: string;
  createdAt: string;
}

export interface StockAuditDraftEntry {
  countedQty?: number;
  reason?: StockAuditReason;
  note?: string;
  updatedAt: string;
}

/** Nháp phiên kiểm kho đang đếm dở — CHỈ lưu cục bộ trên máy đang đếm, KHÔNG đồng bộ */
export interface StockAuditDraft {
  id: 'active';
  sessionId: string;
  auditDate: string;
  startedAt: string;
  deviceId: string;
  deviceName?: string;
  entries: Record<string, StockAuditDraftEntry>;
  note?: string;
  updatedAt: string;
}

/** Khóa phiên kiểm kho đang mở (đồng bộ qua sharedSettings để máy kia biết và cảnh báo) */
export interface ActiveStockAuditLock {
  sessionId: string;
  deviceId: string;
  deviceName: string;
  startedAt: string;
  updatedAt: string;
}

export interface PurchaseReceiptItem {
  materialId: string;
  materialName: string;
  quantity: number;
  unitCost: number;
}

export interface PurchaseReceipt extends SyncMeta {
  id: string;
  date: string; // ISO YYYY-MM-DD
  supplier?: string;
  items: PurchaseReceiptItem[];
  totalAmount: number;
  note?: string;
  /** Ảnh bill nén (nếu có — dùng cho Chặng 6 AI bill) */
  billPhotoBase64?: string;
  createdAt: string;
}

export interface MaterialAlias extends SyncMeta {
  id: string;
  aliasText: string;
  aliasKey: string;
  materialId: string;
  createdAt: string;
}

export type AiFeatureKey =
  | 'voice_quick_entry'
  | 'bill_scanner'
  | 'machine_label_scanner'
  | 'message_rewrite'
  | 'customer_chat_reader'
  | 'bank_transfer_reader'
  | 'receipt_comment'
  | 'tds_reader'
  | 'troubleshooter'
  | 'morning_briefing'
  | 'care_message_composer'
  | 'customer_tagger'
  | 'stats_voice_qa'
  | 'knowledge_qa'
  | 'report_commentary'
  | 'social_post_proposal';

export type AiFeatureToggles = Record<AiFeatureKey, boolean>;

export interface AiModelOption {
  id: string;
  displayName: string;
  description?: string;
}

export type DefaultVoiceTone = 'than_thien' | 'lich_su' | 'ngan_gon';

export interface BusinessProfile {
  displayName: string;
  phone: string;
  zaloPhone?: string;
  serviceArea: string;
  shortBio: string;
  defaultTone: DefaultVoiceTone;
}

/** Ví dụ học từ chỗ chủ app sửa kết quả AI trước khi Lưu (mỗi tính năng giữ tối đa 20 ví dụ gần nhất) */
export interface AiLearningExample extends SyncMeta {
  id: string;
  feature: AiFeatureKey;
  inputSummary: string;
  correctedOutput: string;
  createdAt: string;
}

/** Đánh dấu kỳ chạy định kỳ của AI (6C/6D) để chống tạo trùng giữa 2 máy */
export interface AiPeriodicRun extends SyncMeta {
  /** Khóa duy nhất `${feature}__${periodKey}` */
  id: string;
  feature: string;
  periodKey: string;
  createdByDeviceId: string;
  /** Nội dung AI đã tạo cho kỳ này (ví dụ 1–2 câu ưu tiên buổi sáng) để máy kia hiển thị luôn không gọi lại API */
  resultText?: string;
  createdAt: string;
}

export interface MachinePriceHistoryEntry {
  date: string; // ISO YYYY-MM-DD
  dealerPrice: number;
  source?: 'csv' | 'manual' | 'crawl';
}

export type MachineProductStatus = 'dang_ban' | 'ngung_ban';

export interface MachineProduct extends SyncMeta {
  id: string;
  brand: string;
  model: string;
  fullName: string;
  machineType: MachineType;
  /** Nhóm theo báo giá đại lý */
  priceGroup?: string;
  coreCount?: number;
  /** Công suất lọc (vd: "20 L/giờ") */
  capacity?: string;
  /** Thông số chính ngắn gọn */
  specs?: string;
  /** Bảo hành (vd: "36 tháng chính hãng") */
  warranty?: string;
  /** Giá niêm yết hãng / báo giá (đ) */
  listPrice?: number;
  /** Giá nhập / Giá đại lý (đ) */
  dealerPrice: number;
  /** Giá bán của mình (đ) */
  sellingPrice: number;
  /** Người dùng đã tự sửa giá bán tay -> nhập JSON/web KHÔNG ghi đè */
  manualSellingPrice?: boolean;
  /** Giá bán thực tế trên web Phương Anh (đ) — dùng so sánh chênh lệch */
  webPrice?: number;
  /** Giá niêm yết trên web Phương Anh (đ) */
  webListPrice?: number;
  /** Link sản phẩm trên web Phương Anh */
  webUrl?: string;
  /** Link ảnh sản phẩm (chỉ lưu URL, không tải ảnh vào app) */
  imageUrl?: string;
  /** Ghi chú riêng của chủ app (không bị ghi đè khi nhập JSON/web) */
  notes?: string;
  /** Ngày cập nhật báo giá đại lý (YYYY-MM-DD) */
  priceUpdatedDate?: string;
  /** Chu kỳ thay lõi mặc định theo máy (tháng) */
  defaultCoreMonths?: Partial<Record<CoreGroup, number>>;
  /** Lịch sử giá đại lý để hiện tăng/giảm khi nhập báo giá mới */
  dealerPriceHistory?: MachinePriceHistoryEntry[];
  /** Liên kết vật tư nhóm 'may' trong Kho vật tư (nếu quản lý tồn máy trong Kho) */
  linkedMaterialId?: string;
  /** Đang bán / Ngừng bán (máy không còn ở nguồn thì chuyển ngung_ban, không xóa) */
  status: MachineProductStatus;
  /** Đánh dấu thiếu giá nhập/đại lý để hiện trong Cần kiểm tra */
  missingDealerPrice?: boolean;
  createdAt: string;
}

/** Sổ tay sự cố: lưu nguyên nhân thực tế khi đóng việc sửa chữa để AI tham khảo lần sau (Chặng 6B) */
export interface TroubleshootingLog extends SyncMeta {
  id: string;
  jobId?: string;
  machineId?: string;
  apartmentId?: string;
  brand?: string;
  model?: string;
  symptoms: string[];
  actualCause: string;
  resolution?: string;
  materialsUsed?: string[];
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  /** @deprecated Trường cũ trước 6B.2 */
  tdsIn?: number;
  /** @deprecated Trường cũ trước 6B.2 */
  tdsOut?: number;
  date: string; // YYYY-MM-DD
  createdAt: string;
}

export interface MergeCandidate extends SyncMeta {
  id: string;
  normalizedKey: string;
  project: string;
  apartmentIds: string[];
  resolved: boolean;
  resolution?: 'merged' | 'not_duplicate';
  resolvedAt?: string;
}

export type ZaloUnitFormat = 'normalized' | 'raw';
export type ZaloOpenMethodWithPhone = 'C' | 'D' | 'E';
export type ZaloOpenMethodNoPhone = 'E' | 'D';

export interface AppSettings {
  id: 'main';
  coreMonths: Record<CoreGroup, number>;
  reminderFollowUpDays: number;
  reminderStopDays: number;
  commissionMode: 'fixed' | 'percent';
  commissionFixedDefault: number;
  commissionPercentDefault: number;
  backupRemindDays: number;
  lastBackupAt?: string;
  lastImportAt?: string;
  apiKey?: string;
  /** Mẫu từ khóa tìm kiếm Zalo khi chưa có SĐT, mặc định "{ten} {ma_can}" */
  zaloSearchTemplate?: string;
  /** Cách hiển thị mã căn trong từ khóa Zalo: chuẩn hóa A2.23.08 hoặc giữ nguyên */
  zaloUnitFormat?: ZaloUnitFormat;
  /** Cách mở Zalo khi có SĐT (C: Android intent, D: https://zalo.me, E: zalo://) */
  zaloOpenMethodWithPhone?: ZaloOpenMethodWithPhone;
  /** Cách mở app Zalo khi chưa có SĐT (A: MAIN/LAUNCHER intent, B: intent://, E: zalo://, D: web) */
  zaloOpenMethodNoPhone?: ZaloOpenMethodNoPhone;
  /** Thời lượng mặc định theo loại việc (phút): thay lõi 45, sửa 60, lắp 90, tư vấn 30, bảo hành 45 */
  defaultDurations?: Record<ServiceType, number>;
  /** Giờ làm việc theo từng ngày trong tuần (mặc định T2–CN 08:00–20:00) */
  workingHours?: Record<DayOfWeekKey, DayWorkingHours>;
  /** Thời gian di chuyển mặc định giữa 2 lịch hẹn (phút), mặc định 30 */
  travelMinutesDefault?: number;
  /** Thời gian di chuyển khi cùng tòa/cùng địa chỉ (phút), mặc định 5 */
  travelMinutesSameBuilding?: number;
  /** Nhắc trước lịch hẹn mốc 1 (giờ), mặc định 6 */
  calendarRemindHoursPrimary?: number;
  /** Nhắc trước lịch hẹn mốc 2 (giờ), mặc định 1 (0 = tắt) */
  calendarRemindHoursSecondary?: number;
  /** Cách thêm vào lịch điện thoại mặc định (K1 Android Intent -> fallback K3 sau 1.5s) */
  calendarOpenMethod?: CalendarOpenMethod;
  /** Đã đóng hướng dẫn 1 lần về Thông báo mặc định Google Calendar */
  calendarHintDismissed?: boolean;
  /** Ngưỡng cảnh báo tồn kho tối thiểu mặc định (Chặng 5), mặc định 2 */
  defaultMinStock?: number;
  /** Tháng gần nhất đã nhắc/đóng nhắc kiểm kho ngày 1 hàng tháng (YYYY-MM) */
  inventoryAuditDismissedMonth?: string;
  /** Đánh dấu đã tự sao lưu an toàn trước khi nâng cấp Chặng 5 (Dexie v7) */
  stage5BackedUpAt?: string;
  /** Thời điểm sửa phần cài đặt dùng chung (phục vụ đồng bộ) */
  sharedSettingsUpdatedAt?: string;
  sharedSettingsDeviceId?: string;
  /** Thư mục Sao lưu Google Drive (nhìn thấy được trong My Drive, đồng bộ folderId giữa 2 máy qua sharedSettings) */
  driveBackupFolderId?: string;
  driveBackupFolderName?: string;
  lastDriveBackupAt?: string;
  lastDriveBackupDeviceName?: string;
  driveBackupCount?: number;
  /** Cấu hình đồng bộ Google Drive (CHỈ lưu cục bộ trên từng máy, KHÔNG đồng bộ) */
  googleClientId?: string;
  deviceId?: string;
  deviceName?: string;
  syncEnabled?: boolean;
  syncEmail?: string;
  syncInitialCompleted?: boolean;
  lastSyncedAt?: string;
  uuidMigratedAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v8 (Chặng 5b) */
  stage5bBackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v9 (Chặng 6A) */
  stage6aBackedUpAt?: string;
  /** Cấu hình AI Gemini (Chặng 6A) */
  aiModel?: string;
  aiProModel?: string;
  aiAvailableModels?: AiModelOption[];
  aiFeatures?: AiFeatureToggles;
  /** Mặc định false: khóa API chỉ lưu trên máy, không đồng bộ; bật true nếu muốn chia sẻ sang máy 2 */
  syncApiKeyEnabled?: boolean;
  /** Hồ sơ cá nhân dùng chung cho tin nhắn, phiếu dịch vụ, bài đăng */
  businessProfile?: BusinessProfile;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v10 (Chặng 6B) */
  stage6bBackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v11 (Chặng 6B.1) */
  stage6b1BackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v12 (Chặng 6B.2) */
  stage6b2BackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v13 (Chặng 6C.2) */
  stage6c2BackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v14 (Chặng 6C.3) */
  stage6c3BackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v15 (Chặng 6D) */
  stage6dBackedUpAt?: string;
  /** Đã tự sao lưu JSON 1 lần trước khi nâng lên Dexie v16 (Chặng 6E-1) */
  stage6e1BackedUpAt?: string;
  /** Đã chạy chuyển đổi việc hỏi giá cũ sang bảng inquiries (Chặng 6E-1) */
  stage6e1InquiriesMigratedAt?: string;
  /** Lịch nhắc Sổ khách hỏi giá (mặc định 7 / 7 / 7 ngày — đồng bộ 2 máy qua sharedSettings) */
  inquiryFollowUp1Days?: number;
  inquiryFollowUp2Days?: number;
  inquiryAutoCloseDays?: number;
  /** Cài đặt Trợ lý đăng bài nhóm (Chặng 6D — đồng bộ 2 máy qua sharedSettings) */
  socialConfig?: SocialPostSettings;
  /** Ngày nhắc kiểm kho hàng tháng (1..28, mặc định 1 — đồng bộ qua sharedSettings) */
  auditRemindDay?: number;
  /** Hoãn nhắc kiểm kho đến hết ngày YYYY-MM-DD (lưu cục bộ trên máy) */
  auditSnoozedUntil?: string;
  /** Phiên kiểm kho đang mở trên 1 máy (đồng bộ qua sharedSettings để máy kia cảnh báo) */
  activeAuditLock?: ActiveStockAuditLock | null;
  /** Danh sách tên người chuyển ngân hàng đã đánh dấu "Không phải khách" (chuẩn hóa, lưu cục bộ để tự bỏ qua lần sau) */
  ignoredBankSenders?: string[];
  /** Tài khoản ngân hàng nhận tiền VietQR (đồng bộ qua sharedSettings) */
  bankAccount?: BankAccountConfig;
  /** Ngưỡng TDS Nước sau lõi RO luôn ĐẠT (<= ngưỡng này KHÔNG cảnh báo màng RO dù tỷ lệ loại bỏ < 90%, mặc định 20 ppm) */
  tdsRoAlwaysPassThreshold?: number;
  /** Ngưỡng TDS Nước sau lõi RO cảnh báo kiểm tra màng RO (ppm, mặc định 50) */
  tdsMaxThreshold?: number;
  /** Ngưỡng tăng đột biến TDS Nước sau lõi RO so với mốc trung bình máy (ppm, mặc định 20) */
  tdsJumpThreshold?: number;
  /** Tỷ lệ loại bỏ tối thiểu (1 - SauRO/NướcCấp) (%, mặc định 90 — chỉ áp dụng khi Sau RO > tdsRoAlwaysPassThreshold) */
  tdsMinRejectionPercent?: number;
  /** Ngưỡng tối thiểu TDS Nước sau cụm lõi chức năng (< ngưỡng này cảnh báo lõi khoáng có thể đã hết, mặc định 10 ppm) */
  tdsFunctionalMinThreshold?: number;
  /** Số tháng quá hạn để gom vào nhóm "Lâu không liên lạc" (mặc định 12 tháng, 0 = tắt) */
  longOverdueMonths?: number;
  /** Ngưỡng lệch ±ppm của ô Nước sau cụm lõi chức năng để hiện ghi chú nhẹ "Lõi chức năng thay đổi bất thường" (mặc định 40) */
  tdsFunctionalChangeThreshold?: number;
  /** Vật tư mặc định theo loại thay lõi (Thay 3 lõi thô / Thay lõi RO — đồng bộ 2 máy) */
  defaultCoreMaterials?: DefaultCoreMaterialConfig;
  /** Bật/tắt gợi ý tin cảm ơn sau khi làm xong 1–2 ngày (Chặng 6C, mặc định true) */
  thankYouFollowUpEnabled?: boolean;
  /** Mặc định false: ẩn nhãn riêng tư dưới tên căn ở danh sách & chỉ hiện trong chi tiết khi chạm "Hiện nhãn riêng" */
  showPrivateTagsDefault?: boolean;
  /** Giới hạn tối đa số tin gửi hàng loạt mỗi ngày (tính chung cả 2 máy, mặc định 20) */
  dailyBatchMessageLimit?: number;
}

export interface SyncDeviceInfo {
  deviceId: string;
  deviceName: string;
  lastSyncedAt: string;
  fileId?: string;
  recordCount?: number;
}

export interface SyncConflictLog {
  table: string;
  recordId: string;
  label: string;
  winner: 'local' | 'remote';
  winnerDeviceName: string;
  localUpdatedAt: string;
  remoteUpdatedAt: string;
}

export interface SyncLogEntry {
  id: string;
  timestamp: string;
  status: 'success' | 'error';
  pushedRecords: number;
  pulledRecords: number;
  photosUploaded: number;
  photosDownloaded: number;
  conflicts: SyncConflictLog[];
  message?: string;
}

// =========================================================================
// CHẶNG 6D: TRỢ LÝ ĐĂNG BÀI NHÓM (GẦN 1 CHẠM)
// =========================================================================

export type SocialPlatform = 'zalo' | 'facebook' | 'khac';
export type SocialPostMethod = 'share_direct' | 'open_and_paste';
export type SocialCardTheme = 'sky' | 'emerald' | 'amber';
export type SocialPostTone = 'than_thien' | 'chuyen_nghiep' | 'vui_nhon';

/** Nhóm đăng bài (đồng bộ 2 máy) */
export interface SocialGroup extends SyncMeta {
  id: string;
  name: string;
  platform: SocialPlatform;
  url: string;
  /** Chủ đề / thành viên (vd: cư dân chung cư Gò Vấp, chủ nhà cho thuê...) */
  topic?: string;
  /** Luật nhóm dạng chữ tự do */
  rulesText?: string;
  /** Các ngày trong tuần được phép đăng (0=CN, 1=T2..6=T7); để trống = mọi ngày */
  allowedDaysOfWeek?: number[];
  /** Cấm gắn link trong nội dung bài */
  noLinks?: boolean;
  /** Bắt buộc ghi rõ giá bán trong bài */
  requirePrice?: boolean;
  /** Số ngày tối thiểu giữa 2 lần đăng trong cùng nhóm (mặc định 3) */
  minDaysBetweenPosts: number;
  /** Ngày đăng gần nhất YYYY-MM-DD (tự cập nhật khi đăng thành công) */
  lastPostedAt?: string;
  /** Cách đăng mặc định cho nhóm này (tự nhớ theo lần dùng thành công gần nhất) */
  postMethod: SocialPostMethod;
  enabled: boolean;
  createdAt: string;
}

/** Khuyến mãi đang chạy (đồng bộ 2 máy) */
export interface SocialPromotion extends SyncMeta {
  id: string;
  title: string;
  description: string;
  promoPrice?: number;
  productIds?: string[];
  packageIds?: string[];
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  active: boolean;
  createdAt: string;
}

export type SocialAssetTargetKind = 'machine' | 'package' | 'general';

/** Kho ảnh đăng bài (đồng bộ metadata + đồng bộ ảnh lười post-asset-<id>.jpg giống 4E) */
export interface SocialAsset extends SyncMeta {
  id: string;
  targetKind: SocialAssetTargetKind;
  targetId?: string;
  caption?: string;
  /** Nếu trích từ ảnh công việc khách -> BẮT BUỘC đã kéo che mờ và bấm xác nhận */
  sourceJobPhotoId?: string;
  privacyBlurredConfirmed?: boolean;
  /** Blob JPEG ~1080px đã xóa EXIF/GPS (không đưa vào JSON sync, tải lười qua Drive) */
  blob?: Blob;
  driveUploaded?: boolean;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  createdAt: string;
}

/** Dịp lễ / mùa vụ có sẵn trong app (sửa được, đồng bộ 2 máy) */
export interface SocialHoliday extends SyncMeta {
  id: string;
  name: string;
  kind: 'holiday' | 'season';
  /** Với dịp lễ: MM-DD (lặp hàng năm) hoặc YYYY-MM-DD (vd Tết Nguyên Đán 2027-02-06) */
  startDate?: string;
  endDate?: string;
  /** Với mùa vụ: tháng 1..12 */
  startMonth?: number;
  endMonth?: number;
  /** Gợi ý trước ngày lễ bao nhiêu ngày (mặc định 7) */
  leadDays?: number;
  angleHint?: string;
  enabled: boolean;
}

/** Lịch sử bài đã đăng lên nhóm (đồng bộ 2 máy, phục vụ học dần + Excel) */
export interface SocialPostHistory extends SyncMeta {
  id: string;
  proposalId?: string;
  groupId: string;
  groupName: string;
  platform: SocialPlatform;
  postedDate: string; // YYYY-MM-DD
  postedAt: string; // ISO UTC
  cardTitle: string;
  content: string;
  theme: SocialCardTheme;
  methodUsed: SocialPostMethod;
  productIds?: string[];
  packageIds?: string[];
  contentStyle?: string;
  undone?: boolean;
  createdAt: string;
}

export interface SocialProposalGroupItem {
  groupId: string;
  groupName: string;
  platform: SocialPlatform;
  groupUrl: string;
  postMethod: SocialPostMethod;
  reason: string;
  cardTitle: string;
  cardSubtitle?: string;
  priceText: string;
  promoText?: string;
  theme: SocialCardTheme;
  content: string;
  /** File ảnh thẻ 1080x1350 đã vẽ SẴN (lưu cục bộ để bấm Đăng gọi navigator.share ngay không await) */
  cardBlob?: Blob;
  extraAssetIds?: string[];
  status: 'pending' | 'posted' | 'skipped';
  postedHistoryId?: string;
  postedAt?: string;
}

/** Đề xuất đăng bài chờ duyệt — lưu CỤC BỘ kèm cardBlob đã vẽ sẵn để đăng 1 chạm cả khi offline */
export interface SocialPostProposal {
  id: string;
  periodKey: string; // YYYY-MM-DD
  source: 'ai' | 'offline_template' | 'from_photo';
  status: 'pending' | 'completed' | 'dismissed';
  holidayName?: string;
  promotionId?: string;
  productIds?: string[];
  packageIds?: string[];
  contentStyle?: string;
  items: SocialProposalGroupItem[];
  createdAt: string;
  updatedAt: string;
}

export interface SocialPostSettings {
  enabled: boolean;
  /** Chu kỳ tạo đề xuất (ngày): 2, 3 hoặc tùy chỉnh */
  cycleDays: number;
  /** Giờ tạo đề xuất theo Asia/Ho_Chi_Minh (0..23, mặc định 8) */
  generateHour: number;
  /** Số nhóm gợi ý mỗi lần (mặc định 3) */
  groupsPerProposal: number;
  tone: SocialPostTone;
  defaultCardTheme: SocialCardTheme;
  defaultMethodByPlatform: Record<SocialPlatform, SocialPostMethod>;
  /** Danh sách ID máy bán / gói dịch vụ KHÔNG quảng bá */
  excludedProductIds: string[];
  excludedPackageIds: string[];
  /** Ngày tạo đề xuất gần nhất YYYY-MM-DD */
  lastProposalDate?: string;
}

// ============================================================================
// CHẶNG 6E-1: SỔ KHÁCH HỎI GIÁ (INQUIRY — KHÔNG TẠO CĂN HỘ KHI CHƯA CHỐT)
// ============================================================================

export type InquiryInterestType =
  | 'may_moi'
  | 'thay_loi'
  | 'sua_chua'
  | 'goi_dich_vu'
  | 'khac';

export type InquiryStatus =
  | 'moi_hoi'
  | 'da_nhac_1'
  | 'da_nhac_2'
  | 'khong_tiem_nang'
  | 'da_chot'
  | 'tu_choi';

export type InquiryRejectReason = 'gia_cao' | 'mua_cho_khac' | 'chua_can' | 'khac';

export type InquirySourceKind =
  | 'nhom_dang_bai'
  | 'nguoi_gioi_thieu'
  | 'khach_cu_gioi_thieu'
  | 'khac';

export interface Inquiry extends SyncMeta {
  id: string;
  /** Tên khách hoặc tên hiển thị */
  customerName: string;
  /** Tên Zalo (dùng khi chưa có SĐT để mở tìm Zalo) */
  zaloName?: string;
  /** SĐT (không bắt buộc) */
  phone?: string;
  /** SĐT đã chuẩn hóa (0xxx) để chống trùng & đồng bộ 2 máy */
  phoneNormalized?: string;
  /** Hỏi về: Máy mới / Thay lõi / Sửa chữa / Gói dịch vụ / Khác */
  interestType: InquiryInterestType;
  /** ID máy bán (MachineProduct) nếu hỏi mua máy cụ thể */
  machineProductId?: string;
  /** ID gói mẫu (ServicePackage) nếu hỏi gói dịch vụ cụ thể */
  packageId?: string;
  /** Tên máy / gói / hạng mục khách quan tâm */
  interestLabel?: string;
  /** Giá đã báo cho khách (mặc định giá bán trên app) */
  quotedPrice?: number;
  quotedNote?: string;
  /** Nguồn khách hỏi giá */
  sourceKind: InquirySourceKind;
  /** Nguồn chi tiết tương thích CustomerSource để giữ nguyên khi Chốt sang Contact/Job */
  customerSource?: CustomerSource;
  /** Nhóm đăng bài 6D (nếu khách tới từ nhóm đăng bài 14 ngày) */
  sourceGroupId?: string;
  sourceGroupName?: string;
  /** Người giới thiệu hoặc khách cũ giới thiệu */
  referrerId?: string;
  referrerName?: string;
  /** Khu vực / tòa nhà (chưa tạo căn hộ khi chưa chốt) */
  areaOrBuilding?: string;
  /** Mã căn nếu khách có nêu (dùng kiểm tra trùng mã căn khi Chốt) */
  unitCodeHint?: string;
  notes?: string;
  /** Trạng thái vòng đời: Mới hỏi -> Đã nhắc 1 -> Đã nhắc 2 -> Không tiềm năng; hoặc Đã chốt / Từ chối */
  status: InquiryStatus;
  /** Số lần đã nhắc (0, 1, 2) */
  remindCount: number;
  /** Ngày liên hệ / hỏi giá gần nhất (YYYY-MM-DD) */
  lastContactDate: string;
  /** Ngày nhắc gần nhất (YYYY-MM-DD) */
  lastRemindedDate?: string;
  /** Ngày đến hạn nhắc tiếp theo hoặc mốc tự đóng sau nhắc 2 (YYYY-MM-DD) */
  nextFollowUpDate?: string;
  /** Số lần khách đã phản hồi lại */
  repliedCount?: number;
  /** Lý do từ chối khi status === 'tu_choi' */
  rejectReason?: InquiryRejectReason;
  rejectNote?: string;
  closedAt?: string;
  /** Liên kết tới việc gốc nếu chuyển từ dữ liệu cũ (việc gốc KHÔNG bị xóa hay sửa) */
  sourceJobId?: string;
  sourceApartmentId?: string;
  sourceContactId?: string;
  /** Liên kết tới căn / khách / việc khi bấm Chốt */
  convertedApartmentId?: string;
  convertedContactId?: string;
  convertedJobId?: string;
  createdAt: string;
  updatedAt: string;
}
