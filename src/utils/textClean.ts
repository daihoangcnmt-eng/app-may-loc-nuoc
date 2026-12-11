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
        .replace(/([,;:])([^\s\d\n])/g, '$1 $2')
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
 * - Giữ nguyên mã căn (A2.23.08, B.05.03, SB24.12...) và từ viết tắt toàn hoa (TDM, NOXH, HCM, KDC, VSIP, MP3...)
 * - Chỉ viết hoa chữ cái đầu cho tên riêng địa danh/tòa nhà viết thường; KHÔNG viết hoa các từ thường trong câu/cụm mô tả ("gần", "đường", "đang xây", "nhà mình"...)
 */
export function formatPlaceName(raw?: string): string {
  const cleaned = cleanMessageText(raw || '');
  if (!cleaned) return '';

  // Giữ nguyên mã căn hộ (A2.23.08, B.05.03, C1.204, SB24.12, B0503...)
  if (/^[A-Z]{1,2}\d?(?:[.\-]\d{1,3}){1,2}$/i.test(cleaned) || /^[A-Z]{1,2}\d{3,5}$/i.test(cleaned)) {
    return cleaned.toUpperCase();
  }

  // Các cụm địa danh giữ nguyên kiểu viết chuẩn của từ đầu (ví dụ "quận 7" -> "Quận 7", "phường ..." -> "Phường ...")
  const tokens = cleaned.split(/(\s+|,\s*)/);
  let wordIndex = 0;

  return tokens
    .map((token) => {
      if (!token || /^\s+$/.test(token) || /^,\s*$/.test(token)) return token;
      const currentWordIdx = wordIndex++;

      // Giữ nguyên các mã/từ có chứa chữ số (q7 -> Q7, MP3 -> MP3, A2.23.08 -> A2.23.08, 56 -> 56)
      if (/\d/.test(token)) {
        if (/^[a-z]\d+$/i.test(token)) return token.toUpperCase();
        return token;
      }

      // Giữ nguyên mọi từ đã viết HOA hoàn toàn (TDM, NOXH, HCM, KDC, VSIP...)
      if (token === token.toUpperCase() && /[A-ZÀ-Ỹ]/.test(token)) {
        return token;
      }

      const lower = token.toLowerCase();

      // Từ viết tắt chuẩn địa danh (cc, tdm, noxh, hcm, vsip, kdc) -> VIẾT HOA
      if (PRESERVE_UPPER_ACRONYMS.has(lower)) {
        return token.toUpperCase();
      }

      // Viết tắt hành chính 1 ký tự "q" (quận), "p" (phường) -> "Q", "P"
      if (lower === 'q' || lower === 'p') {
        return token.toUpperCase();
      }

      // "nhà bè" là tên huyện (địa danh riêng), còn "nhà mình" / "nhà riêng" là từ thường
      const isCommon = COMMON_LOWER_WORDS.has(lower);
      if (isCommon) {
        // Trường hợp "quận 7" / "phường ..." ở đầu cụm: viết hoa chữ cái đầu nếu là đơn vị hành chính đứng đầu
        if (currentWordIdx === 0 && (lower === 'quận' || lower === 'phường' || lower === 'xã')) {
          return token.charAt(0).toUpperCase() + token.slice(1);
        }
        // "nhà" trong "nhà bè" là địa danh riêng -> kiểm tra từ kế tiếp bên dưới ở bước hậu xử lý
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
