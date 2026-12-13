/**
 * Chuyển đổi thông báo lỗi kỹ thuật / tiếng Anh / mã HTTP thô sang tiếng Việt dễ hiểu cho người dùng.
 */
export function formatFriendlyErrorVN(err: unknown, fallback = 'Đã xảy ra sự cố. Vui lòng thử lại.'): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : '';
  const msg = raw.trim();
  if (!msg) return fallback;
  const lower = msg.toLowerCase();

  if (
    lower.includes('loading chunk') ||
    lower.includes('dynamically imported module') ||
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed')
  ) {
    return 'Không tải được phần màn hình này (có thể vừa có bản cập nhật mới hoặc mất mạng). Hãy bấm "Tải lại".';
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed') ||
    lower.includes('err_network') ||
    lower.includes('network request failed') ||
    (lower.includes('fetch') && lower.includes('network'))
  ) {
    return 'Không có kết nối mạng hoặc không liên lạc được máy chủ. Hãy kiểm tra Wi-Fi / 4G và thử lại.';
  }

  if (
    lower.includes('quotaexceeded') ||
    lower.includes('exceeded the quota') ||
    lower.includes('storage quota') ||
    lower.includes('database or disk is full')
  ) {
    return 'Bộ nhớ trên điện thoại đang đầy. Hãy xóa bớt ảnh cũ hoặc dọn trống dung lượng rồi thử lại.';
  }

  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return 'Thao tác bị quá thời gian chờ hoặc đã hủy. Vui lòng thử lại.';
  }

  if (lower.includes('notallowederror') || lower.includes('permission denied') || lower.includes('not allowed')) {
    return 'Trình duyệt chưa được cấp quyền thực hiện thao tác này. Hãy kiểm tra quyền trong cài đặt trình duyệt.';
  }

  if (
    lower.includes('unexpected token') ||
    lower.includes('json.parse') ||
    lower.includes('is not valid json') ||
    lower.includes('unexpected end of json')
  ) {
    return 'Dữ liệu đọc được không đúng định dạng. Vui lòng thử lại.';
  }

  return msg;
}

export function formatDriveHttpErrorVN(status: number, rawBody = ''): string {
  if (status === 401) {
    return 'Phiên đăng nhập Google đã hết hạn. Vui lòng bấm "Đăng nhập lại" trong Cài đặt → Đồng bộ Google Drive.';
  }
  if (status === 403) {
    const lower = rawBody.toLowerCase();
    if (lower.includes('storagequotaexceeded') || lower.includes('quota')) {
      return 'Google Drive của bạn đã hết dung lượng lưu trữ.';
    }
    return 'Tài khoản Google chưa đủ quyền truy cập Google Drive. Hãy đăng nhập lại và cấp đủ quyền.';
  }
  if (status === 404) {
    return 'Không tìm thấy tệp hoặc thư mục sao lưu trên Google Drive (có thể đã bị xóa).';
  }
  if (status === 429) {
    return 'Google Drive đang giới hạn tốc độ tạm thời. Hãy đợi vài giây rồi thử lại.';
  }
  if (status >= 500) {
    return 'Máy chủ Google Drive đang bận tạm thời. Vui lòng thử lại sau ít phút.';
  }
  return `Không kết nối được Google Drive. Vui lòng thử lại sau.`;
}
