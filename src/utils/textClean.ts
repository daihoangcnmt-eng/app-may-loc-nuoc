/**
 * Làm sạch chuỗi nội dung tin nhắn:
 * - Bỏ khoảng trắng thừa trước dấu câu (, . ! ? : ;)
 * - Gộp khoảng trắng đôi thành 1 khoảng trắng (giữ nguyên xuống dòng)
 * - Đảm bảo khoảng trắng gọn sau dấu phẩy/chấm phẩy/hai chấm
 */
export function cleanMessageText(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]+([,.;:!?])/g, '$1')
        .replace(/([,;:])(?!\/\/)([^\s\d\n])/g, '$1 $2')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Các từ viết tắt địa danh/chung cư/khu vực luôn giữ VIẾT HOA */
const PRESERVE_UPPER_ACRONYMS = new Set([
  'tdm',
  'noxh',
  'kdc',
  'vsip',
  'hcm',
  'tphcm',
  'cc',
  'cht',
  'bd',
]);

/** Các từ thường trong cụm mô tả vị trí — KHÔNG tự viết hoa giữa cụm */
const COMMON_LOWER_WORDS = new Set([
  'gần',
  'đường',
  'số',
  'khu',
  'phố',
  'dự',
  'án',
  'đang',
  'xây',
  'tầng',
  'nhà',
  'mình',
  'riêng',
  'vực',
  'ở',
  'tại',
  'cạnh',
  'sau',
  'trước',
  'đối',
  'diện',
  'hẻm',
  'ngõ',
  'lô',
  'tòa',
  'tháp',
  'căn',
  'phường',
  'quận',
  'xã',
  'ấp',
  'tỉnh',
]);

/**
 * Chuẩn hóa tên địa danh / tòa nhà / mã căn:
 * - Làm sạch khoảng trắng thừa trước dấu phẩy/chấm ("định hòa , TDM" -> "Định Hòa, TDM")
 * - Mở rộng tiền tố hành chính khi đứng trước tên riêng/số:
 *   + "q"/"q."/"Q" + tên hoặc "q7"/"Q7" -> "Quận ..."
 *   + "p"/"p."/"P" + tên hoặc "p12"/"P12" -> "Phường ..."
 *   + "tp"/"tp." -> "TP. ..."
 *   + "tx"/"tx." -> "TX. ..."
 * - Giữ nguyên "TDM", "HCM", "NOXH", "CC", "KDC", "VSIP", "MP3" và mã căn (A2.23.08, B.05.03...)
 * - KHÔNG viết hoa từ thường trong câu/cụm mô tả ("gần", "đường", "đang xây", "nhà mình"...)
 */
export function formatPlaceName(raw?: string): string {
  const cleaned = cleanMessageText(raw || '');
  if (!cleaned) return '';

  // Giữ nguyên mã căn hộ (A2.23.08, B.05.03, C1.204, SB24.12, B0503...) nhưng không bắt nhầm q.7 / p.12
  if (
    /^[A-Z]{1,2}\d?[.\-]\d{1,2}[.\-]\d{1,2}$/i.test(cleaned) ||
    /^[A-Z]{1,2}\d{1,2}[.\-]\d{2,3}$/i.test(cleaned) ||
    /^[A-Z]{1,2}\d{3,5}$/i.test(cleaned)
  ) {
    return cleaned.toUpperCase();
  }

  // Bước 1: Mở rộng tiền tố hành chính gọn gàng trước khi chuẩn hóa từng từ
  const expanded = cleaned
    // "q7", "Q7", "q.7", "Q. 7" -> "Quận 7"
    .replace(/(^|[\s,(])q\.?\s*(\d{1,2})(?=$|[\s,.)])/gi, '$1Quận $2')
    // "p12", "P12", "p.12" -> "Phường 12"
    .replace(/(^|[\s,(])p\.?\s*(\d{1,2})(?=$|[\s,.)])/gi, '$1Phường $2')
    // "q tân phú", "q. tân phú", "Q Tân Phú" -> "Quận tân phú" (sẽ viết hoa tên riêng ở bước 2)
    .replace(/(^|[\s,(])q\.?\s+(?=[a-zA-ZÀ-Ỹà-ỹ])/gi, '$1Quận ')
    // "p Bình Nhâm", "p. bình chuẩn", "P Bình Chuẩn" -> "Phường Bình Nhâm"
    .replace(/(^|[\s,(])p\.?\s+(?=[a-zA-ZÀ-Ỹà-ỹ])/gi, '$1Phường ')
    // "tp thủ đức", "tp. hcm", "TP Thủ Đức" -> "TP. thủ đức"
    .replace(/(^|[\s,(])tp\.?\s+(?=[a-zA-ZÀ-Ỹà-ỹ0-9])/gi, '$1TP. ')
    // "tx thuận an", "tx. bến cát" -> "TX. thuận an"
    .replace(/(^|[\s,(])tx\.?\s+(?=[a-zA-ZÀ-Ỹà-ỹ0-9])/gi, '$1TX. ');

  const tokens = expanded.split(/(\s+|,\s*)/);
  let wordIndex = 0;

  return tokens
    .map((token) => {
      if (!token || /^\s+$/.test(token) || /^,\s*$/.test(token)) return token;
      const currentWordIdx = wordIndex++;

      // Giữ nguyên tiền tố TP. / TX. / Quận / Phường đã chuẩn hóa
      if (token === 'TP.' || token === 'TX.' || token === 'Quận' || token === 'Phường') {
        return token;
      }

      // Giữ nguyên các mã/từ có chứa chữ số (MP3, A2.23.08, 56, 7...)
      if (/\d/.test(token)) {
        return token;
      }

      // Giữ nguyên mọi từ đã viết HOA hoàn toàn (TDM, NOXH, HCM, KDC, VSIP, CC...)
      if (token === token.toUpperCase() && /[A-ZÀ-Ỹ]/.test(token)) {
        return token;
      }

      const lower = token.toLowerCase();

      // Từ viết tắt chuẩn địa danh (cc, tdm, noxh, hcm, vsip, kdc) -> VIẾT HOA
      if (PRESERVE_UPPER_ACRONYMS.has(lower)) {
        return token.toUpperCase();
      }

      const isCommon = COMMON_LOWER_WORDS.has(lower);
      if (isCommon) {
        if (currentWordIdx === 0 && (lower === 'quận' || lower === 'phường' || lower === 'xã')) {
          return token.charAt(0).toUpperCase() + token.slice(1);
        }
        return token;
      }

      // Chỉ viết hoa chữ cái đầu nếu từ gốc đang viết thường toàn bộ (tên địa danh/tòa nhà viết thường)
      if (token === lower && /^[a-zà-ỹ]/.test(token)) {
        return token.charAt(0).toUpperCase() + token.slice(1);
      }

      return token;
    })
    .join('')
    .replace(/(^|\s)nhà Bè(?=$|[\s,.)])/g, '$1Nhà Bè');
}
