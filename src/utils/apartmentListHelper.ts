import type { Apartment, Contact, ContactRole, CustomerTag } from '../types/models.ts';
import { ALL_CUSTOMER_TAGS, PRIVATE_CUSTOMER_TAGS } from './customerTagEngine.ts';

export type ApartmentSortMode = 'due_priority' | 'recent_done';

export interface ApartmentFilterState {
  search: string;
  sortMode: ApartmentSortMode;
  roleFilter: 'all' | ContactRole;
  tagFilter: 'all' | CustomerTag;
  onlyDue: boolean;
  onlyReferrer: boolean;
}

export const DEFAULT_APARTMENT_FILTERS: ApartmentFilterState = {
  search: '',
  sortMode: 'due_priority',
  roleFilter: 'all',
  tagFilter: 'all',
  onlyDue: false,
  onlyReferrer: false,
};

/** Reset TẤT CẢ bộ lọc & sắp xếp của màn Căn hộ về mặc định (sửa lỗi 7A.2 thiếu reset tagFilter) */
export function resetApartmentFilters(): ApartmentFilterState {
  return { ...DEFAULT_APARTMENT_FILTERS };
}

export function countActiveApartmentFilters(state: ApartmentFilterState): number {
  let count = 0;
  if (state.sortMode !== 'due_priority') count += 1;
  if (state.roleFilter !== 'all') count += 1;
  if (state.tagFilter !== 'all') count += 1;
  if (state.onlyDue) count += 1;
  if (state.onlyReferrer) count += 1;
  return count;
}

export function hasAnyApartmentFilter(state: ApartmentFilterState): boolean {
  return (
    state.search.trim() !== '' ||
    state.sortMode !== 'due_priority' ||
    state.roleFilter !== 'all' ||
    state.tagFilter !== 'all' ||
    state.onlyDue ||
    state.onlyReferrer
  );
}

export interface ApartmentCardTitleInfo {
  title: string;
  missingUnitCode: boolean;
}

/**
 * Quy tắc tiêu đề thẻ căn hộ (Chặng 7C-2 Mục 2):
 * - Có mã căn (normalizedUnitCode || unitCode) -> tiêu đề = mã căn.
 * - Chưa có mã căn -> tiêu đề = tên khách + nhãn nhỏ "Chưa có mã căn" (KHÔNG lấy tên dự án làm tiêu đề).
 */
export function resolveApartmentCardTitle(
  apt: Pick<Apartment, 'normalizedUnitCode' | 'unitCode' | 'detailAddress' | 'project'>,
  primaryContact?: Pick<Contact, 'name'>
): ApartmentCardTitleInfo {
  const unit = (apt.normalizedUnitCode || apt.unitCode || '').trim();
  if (unit) {
    return { title: unit, missingUnitCode: false };
  }
  const customerName = primaryContact?.name?.trim();
  if (customerName) {
    return { title: customerName, missingUnitCode: true };
  }
  const detail = (apt.detailAddress || '').trim();
  if (detail && detail.toLowerCase() !== (apt.project || '').trim().toLowerCase()) {
    return { title: detail, missingUnitCode: true };
  }
  return { title: 'Khách chưa rõ tên', missingUnitCode: true };
}

/**
 * Bảng chọn nhãn ở màn Căn hộ:
 * - Chỉ liệt kê nhãn có ít nhất 1 căn khớp (count > 0).
 * - Nhãn riêng tư theo công tắc Cài đặt `showPrivateTagsDefault`.
 */
export function getFilterableCustomerTags(params: {
  allRowTags: CustomerTag[][];
  showPrivateTags: boolean;
}): Array<{ tag: CustomerTag; count: number }> {
  const { allRowTags, showPrivateTags } = params;
  const counts = new Map<CustomerTag, number>();
  for (const tags of allRowTags) {
    for (const t of tags) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }

  return ALL_CUSTOMER_TAGS.filter((tag) => {
    const cnt = counts.get(tag) ?? 0;
    if (cnt === 0) return false;
    if (!showPrivateTags && PRIVATE_CUSTOMER_TAGS.includes(tag)) return false;
    return true;
  }).map((tag) => ({ tag, count: counts.get(tag) ?? 0 }));
}
