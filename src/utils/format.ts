import type {
  ContactRole,
  CoreGroup,
  CustomerSource,
  DayOfWeekKey,
  JobPhotoCategory,
  JobStatus,
  MachineType,
  MaterialGroup,
  ServiceType,
} from '../types/models';

export function formatMoney(amount: number | undefined | null): string {
  const n = Math.round(Number(amount) || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${abs}đ`;
}

export function formatDateVN(isoDate?: string | null): string {
  if (!isoDate) return '—';
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatDateTimeVN(iso?: string | null): string {
  if (!iso) return 'Chưa sao lưu';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} lúc ${hh}:${mi}`;
}

export function todayISO(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const ROLE_LABELS: Record<ContactRole, string> = {
  chu_nha: 'Chủ nhà',
  khach_thue: 'Khách thuê',
  chua_ro: 'Chưa rõ',
};

export const SOURCE_LABELS: Record<CustomerSource, string> = {
  quang_cao_zalo: 'Quảng cáo Zalo',
  quang_cao_fb: 'Quảng cáo Facebook',
  zalo_tu_nhan: 'Zalo tự nhắn',
  fb_tu_nhan: 'Facebook tự nhắn',
  nguoi_gioi_thieu: 'Người giới thiệu',
  zalo_chua_ro: 'Zalo (chưa rõ quảng cáo)',
  fb_chua_ro: 'Facebook (chưa rõ quảng cáo)',
  khac: 'Khác',
};

export const SERVICE_LABELS: Record<ServiceType, string> = {
  thay_loi: 'Thay lõi lọc',
  sua_chua: 'Sửa chữa máy',
  lap_dat: 'Lắp đặt',
  tu_van: 'Tư vấn mua máy',
  bao_hanh: 'Bảo hành',
};

export const STATUS_LABELS: Record<JobStatus, string> = {
  moi_lien_he: 'Mới liên hệ',
  da_bao_gia: 'Đã báo giá',
  hen: 'Hẹn',
  da_xong: 'Đã xong',
  doi_phan_hoi: 'Đợi phản hồi',
  khong_phan_hoi: 'Không phản hồi',
  huy: 'Hủy',
};

export const MATERIAL_GROUP_LABELS: Record<MaterialGroup, string> = {
  loi_tho: 'Lõi thô 1-2-3',
  loi_ro: 'Lõi RO',
  cum_chuc_nang: 'Cụm chức năng 5-10',
  phu_kien: 'Phụ kiện',
  may: 'Máy lọc nước',
};

export const CORE_GROUP_LABELS: Record<CoreGroup, string> = {
  loi_tho: 'Lõi thô 1-2-3',
  cum_chuc_nang: 'Cụm chức năng 5-10',
  loi_ro: 'Lõi RO',
};

export const MACHINE_TYPE_LABELS: Record<MachineType, string> = {
  ro_de_gam: 'RO để gầm',
  ro_co_tu: 'RO có tủ',
  nong_nguoi: 'Nóng nguội',
  nong_lanh: 'Nóng lạnh',
  ion_kiem: 'ION kiềm',
  nano_uf: 'Nano UF',
  loc_tong: 'Lọc tổng',
  khac: 'Khác',
};

export const JOB_PHOTO_CATEGORY_LABELS: Record<JobPhotoCategory, string> = {
  truoc: 'Trước khi làm',
  sau: 'Sau khi làm',
  loi_cu: 'Lõi cũ',
  tem_may: 'Tem máy',
  phieu_dich_vu: 'Phiếu dịch vụ',
  khac: 'Khác',
};

export const DAY_OF_WEEK_LABELS: Record<DayOfWeekKey, string> = {
  mon: 'Thứ 2',
  tue: 'Thứ 3',
  wed: 'Thứ 4',
  thu: 'Thứ 5',
  fri: 'Thứ 6',
  sat: 'Thứ 7',
  sun: 'Chủ nhật',
};

export const ALL_DAYS_ORDER: DayOfWeekKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function formatBytesVN(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}
