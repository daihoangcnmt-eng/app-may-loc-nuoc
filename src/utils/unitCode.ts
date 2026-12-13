function cleanUnitStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\r\n/g, '\n').trim();
}

/** Chuẩn hóa mã căn hộ (ví dụ "a2,23,08", "A22308", "B-09-15", "B0503") → "A2.23.08", "B.09.15", "B.05.03" */
export function normalizeUnitCode(raw: string): string {
  const s = cleanUnitStr(raw).replace(/\n.*/s, '').trim();
  if (!s) return '';

  // Loại trừ các chuỗi mô tả máy hoặc địa chỉ dài không phải mã căn
  const lower = s.toLowerCase();
  if (
    lower.includes('lõi') ||
    lower.includes('đường') ||
    lower.includes('khu phố') ||
    lower.includes('dự án') ||
    lower.includes('gần ') ||
    lower.includes('kdc ') ||
    lower.includes('noxh') ||
    lower.includes('tầng ') ||
    lower.includes('vsip') ||
    lower.includes('mizuki') ||
    lower.includes('lái thiêu') ||
    lower.includes('bình chuẩn') ||
    lower.includes('chơn thành') ||
    lower.includes('lê văn lương') ||
    s.length > 16
  ) {
    return '';
  }

  const upper = s.toUpperCase().replace(/\s+/g, ' ').trim();

  // Dạng có 3 phần rõ ràng: A2.23.08, A2 23 08, a2,23,08, A2-14-08, B.18.15, B-09-15, E11,03, SB24.12
  const m3 = upper.match(/^([A-Z]{1,2}\d?)[\s.,-]+(\d{1,2})[\s.,-]+(\d{1,2})$/);
  if (m3) {
    const block = m3[1];
    const floor = m3[2].padStart(2, '0');
    const room = m3[3].padStart(2, '0');
    return `${block}.${floor}.${room}`;
  }

  // Dạng Block + 4 chữ số liền nhau hoặc tách 1 dấu: A1-1807, A2 1312, A21715, A11807, A22701, B0503, B2711, b2414, A1104
  const mBlock4 = upper.match(/^([A-Z]{1,2}\d?)[\s.,-]*(\d{2})(\d{2})$/);
  if (mBlock4) {
    const block = mBlock4[1];
    const floor = mBlock4[2];
    const room = mBlock4[3];
    return `${block}.${floor}.${room}`;
  }

  // Dạng Block + 2 số + dấu + 2 số: B14.09, B04-13, B26,02, B05.03, C13.08, SB24.12, B15 15
  const m2 = upper.match(/^([A-Z]{1,2})(\d{1,2})[\s.,-]+(\d{2})$/);
  if (m2) {
    const block = m2[1];
    const floor = m2[2].padStart(2, '0');
    const room = m2[3].padStart(2, '0');
    return `${block}.${floor}.${room}`;
  }

  // Dạng E home 4: C1.204, C2 017, C4229
  const mEhome = upper.match(/^([A-Z]\d)[\s.,-]+(\d{3})$/);
  if (mEhome) {
    return `${mEhome[1]}.${mEhome[2]}`;
  }
  const mEhomeCompact = upper.match(/^([A-Z]\d)(\d{3})$/);
  if (mEhomeCompact) {
    return `${mEhomeCompact[1]}.${mEhomeCompact[2]}`;
  }

  return '';
}
