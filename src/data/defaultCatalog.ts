import type {
  AppSettings,
  DayOfWeekKey,
  DayWorkingHours,
  Material,
  MessageTemplate,
  ServicePackage,
  ServiceType,
} from '../types/models';

export const DEFAULT_SERVICE_DURATIONS: Record<ServiceType, number> = {
  thay_loi: 45,
  sua_chua: 60,
  lap_dat: 90,
  tu_van: 30,
  bao_hanh: 45,
};

export const DEFAULT_WORKING_HOURS: Record<DayOfWeekKey, DayWorkingHours> = {
  mon: { enabled: true, start: '08:00', end: '20:00' },
  tue: { enabled: true, start: '08:00', end: '20:00' },
  wed: { enabled: true, start: '08:00', end: '20:00' },
  thu: { enabled: true, start: '08:00', end: '20:00' },
  fri: { enabled: true, start: '08:00', end: '20:00' },
  sat: { enabled: true, start: '08:00', end: '20:00' },
  sun: { enabled: true, start: '08:00', end: '20:00' },
};

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'main',
  coreMonths: {
    loi_tho: 9,
    cum_chuc_nang: 18,
    loi_ro: 24,
  },
  reminderFollowUpDays: 3,
  reminderStopDays: 7,
  commissionMode: 'fixed',
  commissionFixedDefault: 45000,
  commissionPercentDefault: 15,
  backupRemindDays: 7,
  zaloSearchTemplate: '{ten} {ma_can}',
  zaloUnitFormat: 'normalized',
  zaloOpenMethodWithPhone: 'C',
  zaloOpenMethodNoPhone: 'E',
  defaultDurations: { ...DEFAULT_SERVICE_DURATIONS },
  workingHours: {
    mon: { ...DEFAULT_WORKING_HOURS.mon },
    tue: { ...DEFAULT_WORKING_HOURS.tue },
    wed: { ...DEFAULT_WORKING_HOURS.wed },
    thu: { ...DEFAULT_WORKING_HOURS.thu },
    fri: { ...DEFAULT_WORKING_HOURS.fri },
    sat: { ...DEFAULT_WORKING_HOURS.sat },
    sun: { ...DEFAULT_WORKING_HOURS.sun },
  },
  travelMinutesDefault: 30,
  travelMinutesSameBuilding: 5,
  calendarRemindHoursPrimary: 6,
  calendarRemindHoursSecondary: 1,
  calendarOpenMethod: 'K3',
  defaultMinStock: 2,
};

/**
 * Bảng giá vật tư mặc định (CHỈ gồm tên vật tư & giá niêm yết/nhập phổ biến,
 * tuyệt đối không chứa bất kỳ thông tin cá nhân nào của khách hàng).
 */
export const DEFAULT_MATERIALS: Material[] = [
  // Lõi thô 1-2-3
  { id: 'mat_tho_kangaroo_thuong', name: 'Kangaroo thường 1-2-3', group: 'loi_tho', importPrice: 85000, refPrice: 150000, active: true },
  { id: 'mat_tho_kangaroo_duc', name: 'Kangaroo đúc 1-2-3', group: 'loi_tho', importPrice: 180000, refPrice: 270000, active: true },
  { id: 'mat_tho_karofi_duo', name: 'Karofi thường Duo 1-2-3', group: 'loi_tho', importPrice: 120000, refPrice: 170000, active: true },
  { id: 'mat_tho_karofi_smax_pro', name: 'Karofi Smax Pro 1-2-3', group: 'loi_tho', importPrice: 135000, refPrice: 200000, active: true },
  { id: 'mat_tho_karofi_smax_prov', name: 'Karofi Smax Pro V 1-2-3', group: 'loi_tho', importPrice: 180000, refPrice: 240000, active: true },
  { id: 'mat_tho_mutoshi_thuong', name: 'Mutoshi thường 1-2-3', group: 'loi_tho', importPrice: 70000, refPrice: 130000, active: true },
  { id: 'mat_tho_mutoshi_duc', name: 'Mutoshi đúc 1-2-3', group: 'loi_tho', importPrice: 180000, refPrice: 230000, active: true },
  { id: 'mat_tho_sunhouse_thuong', name: 'Sunhouse thường 1-2-3', group: 'loi_tho', importPrice: 90000, refPrice: 150000, active: true },
  { id: 'mat_tho_aqua_thuong', name: 'Aqua thường 1-2-3', group: 'loi_tho', importPrice: 50000, refPrice: 70000, active: true },

  // Lõi RO
  { id: 'mat_ro_filmtec', name: 'RO Mỹ Filmtec', group: 'loi_ro', importPrice: 270000, refPrice: 370000, active: true },
  { id: 'mat_ro_purifim', name: 'RO Mỹ Purifim', group: 'loi_ro', importPrice: 450000, refPrice: 650000, active: true },

  // Cụm chức năng 5-10
  { id: 'mat_cn_karofi_5678', name: 'Karofi 5-6-7-8', group: 'cum_chuc_nang', importPrice: 410000, refPrice: 550000, active: true },
  { id: 'mat_cn_karofi_56789', name: 'Karofi 5-6-7-8-9', group: 'cum_chuc_nang', importPrice: 585000, refPrice: 750000, active: true },
  { id: 'mat_cn_karofi_hp60', name: 'Karofi Smax HP6.0', group: 'cum_chuc_nang', importPrice: 770000, refPrice: 950000, active: true },
  { id: 'mat_cn_karofi_hp62', name: 'Karofi Smax HP6.2', group: 'cum_chuc_nang', importPrice: 750000, refPrice: 950000, active: true },
  { id: 'mat_cn_karofi_t33', name: 'Karofi T33', group: 'cum_chuc_nang', importPrice: 105000, refPrice: 140000, active: true },
  { id: 'mat_cn_kangaroo_59', name: 'Kangaroo 5->9', group: 'cum_chuc_nang', importPrice: 650000, refPrice: 950000, active: true },
  { id: 'mat_cn_kangaroo_59_trang', name: 'Kangaroo 5->9 trắng', group: 'cum_chuc_nang', importPrice: 700000, refPrice: 950000, active: true },
  { id: 'mat_cn_sunhouse_59', name: 'Sunhouse 5->9', group: 'cum_chuc_nang', importPrice: 500000, refPrice: 700000, active: true },
  { id: 'mat_cn_sunhouse_510', name: 'Sunhouse 5->10', group: 'cum_chuc_nang', importPrice: 600000, refPrice: 800000, active: true },
  { id: 'mat_cn_loi10_hydrogen', name: 'Lõi 10 Hydrogen / Khoáng', group: 'cum_chuc_nang', importPrice: 150000, refPrice: 200000, active: true },
  { id: 'mat_cn_uf_han', name: 'UF Hàn Quốc', group: 'cum_chuc_nang', importPrice: 370000, refPrice: 470000, active: true },
  { id: 'mat_cn_nano_ag', name: 'Lõi Nano Ag', group: 'cum_chuc_nang', importPrice: 130000, refPrice: 180000, active: true },

  // Phụ kiện
  { id: 'mat_pk_co_noi', name: 'Co / nối / kẹp / T', group: 'phu_kien', importPrice: 4000, refPrice: 6000, active: true },
  { id: 'mat_pk_van_1chieu', name: 'Van 1 chiều / van khóa', group: 'phu_kien', importPrice: 10000, refPrice: 20000, active: true },
  { id: 'mat_pk_flow', name: 'Van Flow (xả thải)', group: 'phu_kien', importPrice: 15000, refPrice: 20000, active: true },
  { id: 'mat_pk_van_ap_cao', name: 'Van áp cao', group: 'phu_kien', importPrice: 20000, refPrice: 35000, active: true },
  { id: 'mat_pk_van_ap_thap', name: 'Van áp thấp', group: 'phu_kien', importPrice: 20000, refPrice: 35000, active: true },
  { id: 'mat_pk_van_nguon_inox', name: 'Van nguồn inox', group: 'phu_kien', importPrice: 25000, refPrice: 50000, active: true },
  { id: 'mat_pk_van_dien_tu', name: 'Van điện từ', group: 'phu_kien', importPrice: 40000, refPrice: 55000, active: true },
  { id: 'mat_pk_vo_ro', name: 'Vỏ màng RO', group: 'phu_kien', importPrice: 55000, refPrice: 80000, active: true },
  { id: 'mat_pk_voi_inox_karofi', name: 'Vòi inox Karofi', group: 'phu_kien', importPrice: 0, refPrice: 180000, missingImportPrice: true, notes: 'Cần bổ sung giá nhập', active: true },
];

export const DEFAULT_PACKAGES: ServicePackage[] = [
  {
    id: 'pkg_3_loi_tho_thuong',
    name: 'Thay 3 lõi thô máy thường',
    price: 300000,
    targetRole: 'khach_thue',
    isFullSet: false,
    defaultMaterialIds: ['mat_tho_kangaroo_thuong'],
    components: [{ materialId: 'mat_tho_kangaroo_thuong', quantity: 1 }],
    description: 'Trọn gói 3 lõi thô 1-2-3 máy thường + công vệ sinh cốc lọc',
    active: true,
  },
  {
    id: 'pkg_3_loi_tho_mutoshi_duc',
    name: 'Thay 3 lõi thô Mutoshi lõi đúc',
    price: 450000,
    targetRole: 'khach_thue',
    isFullSet: false,
    defaultMaterialIds: ['mat_tho_mutoshi_duc'],
    components: [{ materialId: 'mat_tho_mutoshi_duc', quantity: 1 }],
    description: 'Trọn gói 3 lõi thô Mutoshi đúc nguyên khối + công thay',
    active: true,
  },
  {
    id: 'pkg_cong_lap_dat',
    name: 'Công lắp đặt máy lọc nước',
    price: 250000,
    targetRole: 'tat_ca',
    isFullSet: false,
    defaultMaterialIds: [],
    components: [],
    description: 'Công lắp đặt hoàn chỉnh máy lọc nước tại nhà',
    active: true,
  },
  {
    id: 'pkg_full_karofi',
    name: 'Thay toàn bộ lõi Karofi (Thô + RO + 5-9)',
    price: 1800000,
    targetRole: 'chu_nha',
    isFullSet: true,
    defaultMaterialIds: ['mat_tho_karofi_duo', 'mat_ro_filmtec', 'mat_cn_karofi_56789'],
    components: [
      { materialId: 'mat_tho_karofi_duo', quantity: 1 },
      { materialId: 'mat_ro_filmtec', quantity: 1 },
      { materialId: 'mat_cn_karofi_56789', quantity: 1 },
    ],
    description: 'Gói đồng bộ toàn bộ lõi máy Karofi (ưu tiên gợi ý Chủ nhà)',
    active: true,
  },
  {
    id: 'pkg_full_kangaroo',
    name: 'Thay toàn bộ lõi Kangaroo (Thô + RO + 5-9)',
    price: 1800000,
    targetRole: 'chu_nha',
    isFullSet: true,
    defaultMaterialIds: ['mat_tho_kangaroo_thuong', 'mat_ro_filmtec', 'mat_cn_kangaroo_59'],
    components: [
      { materialId: 'mat_tho_kangaroo_thuong', quantity: 1 },
      { materialId: 'mat_ro_filmtec', quantity: 1 },
      { materialId: 'mat_cn_kangaroo_59', quantity: 1 },
    ],
    description: 'Gói đồng bộ toàn bộ lõi máy Kangaroo (ưu tiên gợi ý Chủ nhà)',
    active: true,
  },
  {
    id: 'pkg_full_sunhouse',
    name: 'Thay toàn bộ lõi Sunhouse (Thô + RO + 5-9)',
    price: 1600000,
    targetRole: 'chu_nha',
    isFullSet: true,
    defaultMaterialIds: ['mat_tho_sunhouse_thuong', 'mat_ro_filmtec', 'mat_cn_sunhouse_59'],
    components: [
      { materialId: 'mat_tho_sunhouse_thuong', quantity: 1 },
      { materialId: 'mat_ro_filmtec', quantity: 1 },
      { materialId: 'mat_cn_sunhouse_59', quantity: 1 },
    ],
    description: 'Gói đồng bộ toàn bộ lõi máy Sunhouse (ưu tiên gợi ý Chủ nhà)',
    active: true,
  },
];

export const DEFAULT_TEMPLATES: MessageTemplate[] = [
  {
    id: 'tpl_nhac_chu_nha',
    key: 'nhac_chu_nha',
    title: 'Nhắc thay lõi — Chủ nhà',
    description: 'Nêu lợi ích thay đồng bộ (máy bền, nước sạch, tránh hư hỏng), kèm giá tham khảo & trọn gói.',
    body: 'Chào anh/chị {ten}, em bên dịch vụ máy lọc nước ở {du_an} ạ. Máy lọc nước căn {ma_can} đến kỳ thay {nhom_loi} rồi ạ.\nThay đồng bộ đúng hạn giúp nước luôn sạch ngọt, giữ máy bền và tránh nghẹt màng hay hỏng bơm về sau.\nGiá tham khảo cửa hàng: {gia_tham_khao} — bên em làm trọn gói tận nhà gồm cả công và vệ sinh chỉ {gia_goi} ạ. Anh/chị tiện khung giờ nào em ghé kiểm tra giúp mình nhé!',
  },
  {
    id: 'tpl_nhac_khach_thue',
    key: 'nhac_khach_thue',
    title: 'Nhắc thay lõi — Khách thuê',
    description: 'Ngắn gọn, nêu rõ giá thay 3 lõi thô.',
    body: 'Chào anh/chị {ten}, máy lọc nước căn {ma_can} ({du_an}) đến hạn thay {nhom_loi} rồi ạ. Trọn gói thay tận nhà {gia_goi} (đã gồm công). Anh/chị rảnh khung giờ nào em ghé thay nhanh 15 phút ạ?',
  },
  {
    id: 'tpl_nhac_chu_nha_can_cho_thue',
    key: 'nhac_chu_nha_can_cho_thue',
    title: 'Báo Chủ nhà (căn cho thuê đến hạn RO / Chức năng)',
    description: 'Dùng khi máy căn đang cho thuê đến hạn lõi RO hoặc cụm chức năng 5-10.',
    body: 'Chào anh/chị {ten}, em là kỹ thuật máy lọc nước từng bảo trì máy căn {ma_can} ({du_an}). Hiện máy căn mình đã đến hạn thay {nhom_loi} để đảm bảo nước sạch và bền máy (khách thuê thường chỉ thay 3 lõi thô).\nTrọn gói bên em {gia_goi}. Anh/chị xem có cần em qua thay giúp mình không ạ?',
  },
  {
    id: 'tpl_bao_gia',
    key: 'bao_gia',
    title: 'Tin nhắn Báo giá chi tiết',
    description: 'Liệt kê vật tư kèm giá tham khảo, sau đó chốt giá trọn gói.',
    body: 'Chào anh/chị {ten}, em gửi báo giá thay lõi/sửa máy căn {ma_can} ({du_an}):\n{danh_sach_vat_tu}\n- Tổng giá tham khảo cửa hàng: {gia_tham_khao}\n=> Bên em làm trọn gói tận nhà (đã gồm công + kiểm tra vệ sinh máy): {gia_goi}.\nAnh/chị chốt khung giờ giúp em để em chuẩn bị lõi qua làm nhé!',
  },
  {
    id: 'tpl_khach_moi_chuyen_den',
    key: 'khach_moi_chuyen_den',
    title: 'Chào người thuê mới / Chủ nhà khi đổi người ở',
    description: 'Dùng khi có khách thuê mới chuyển vào căn hộ.',
    body: 'Chào anh/chị {ten}, em chuyên bảo trì máy lọc nước tại {du_an} và trước đây hay chăm sóc máy căn {ma_can}. Anh/chị mới dọn vào nếu cần kiểm tra nước hoặc thay bộ 3 lõi thô mới cho yên tâm sử dụng (trọn gói {gia_goi}) thì nhắn em ghé hỗ trợ nhanh nhé!',
  },
  {
    id: 'tpl_xac_nhan_lich_hen',
    key: 'xac_nhan_lich_hen',
    title: 'Xác nhận lịch hẹn',
    description: 'Nhắn khách trước giờ hẹn để xác nhận lịch qua làm.',
    body: 'Chào anh/chị {ten}, em xin phép xác nhận lịch hẹn qua làm máy lọc nước căn {ma_can} vào lúc {gio} ngày {ngay} ạ. Anh/chị xác nhận giúp em để em chuẩn bị đầy đủ lõi qua đúng giờ nhé!',
  },
  {
    id: 'tpl_bao_gia_may',
    key: 'bao_gia_may',
    title: 'Báo giá máy lọc nước',
    description: 'Dùng khi tư vấn bán máy mới — chèn tên máy, giá bán, bảo hành, thông số & link tham khảo.',
    body: 'Chào anh/chị {ten}, em gửi thông tin mẫu máy lọc nước phù hợp nhu cầu nhà mình:\n- Mẫu máy: {ten_may}\n- Thông số nổi bật: {thong_so}\n- Bảo hành: {bao_hanh}\n- Giá trọn gói giao lắp tận nhà: {gia_ban}\n- Link tham khảo: {link_web}\nAnh/chị xem ưng mẫu này nhắn em sắp lịch giao lắp tận nơi ạ!',
  },
];
