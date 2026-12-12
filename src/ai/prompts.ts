import type { MessageRewriteStyle } from './schemas.ts';
import { MESSAGE_REWRITE_STYLE_LABELS } from './schemas.ts';

/**
 * NGUYÊN TẮC #2: MỌI LỜI NHẮC (PROMPT) AI TẬP TRUNG TẠI 1 FILE DUY NHẤT `src/ai/prompts.ts`.
 * Luôn trả về JSON đúng schema tiếng Việt, không tự bịa số liệu, đánh dấu ô không chắc trong `uncertainFields`.
 */

export function buildVoiceQuickEntryPrompt(params: {
  todayISO: string;
  userText?: string;
  domainContext: string;
}): string {
  const inputBlock = params.userText
    ? `NỘI DUNG NGƯỜI DÙNG NÓI / GÕ:\n"${params.userText}"`
    : 'HÃY NGHE FILE GHI ÂM ĐÍNH KÈM, CHÉP LỜI CHÍNH XÁC TIẾNG VIỆT VÀ PHÂN TÍCH Ý ĐỊNH.';

  return `Bạn là trợ lý nhập liệu cho thợ dịch vụ máy lọc nước tại Việt Nam. Hôm nay là ngày ${params.todayISO}.

${inputBlock}

QUY TẮC QUAN TRỌNG:
1. Chép lời nguyên văn vào "transcript".
2. Xác định đúng 1 ý định "intent":
   - "create_job": công việc đã xong hoặc đang làm (vd: "xong rồi", "thu 4 trăm rưỡi", "đã thay 3 lõi thô"). Đặt status = "da_xong" nếu người dùng nói đã làm xong/đã thu tiền.
   - "create_appointment": đặt lịch hẹn tương lai (vd: "hẹn chiều mai 3 giờ", "sáng thứ 7 lúc 9h"). Đặt status = "hen", tính rõ dateISO (YYYY-MM-DD) dựa trên hôm nay ${params.todayISO} và timeHHmm (HH:mm 24h, vd chiều 3 giờ = "15:00").
   - "purchase_stock": mua vật tư nhập kho (vd: "mua 5 lõi PP ở Phương Anh 25 nghìn một cái"). Điền supplier và purchaseLines.
   - "add_customer": chỉ lưu khách/căn hộ mới.
   - "add_note": ghi chú sổ tay kỹ thuật / nhắc việc chung.
3. Đổi chính xác tiền kiểu Việt sang số nguyên VNĐ:
   - "450 nghìn" / "4 trăm rưỡi" = 450000
   - "1 triệu 2" / "1 củ 2" = 1200000
   - "2 lít" = 200000
   - "25 nghìn một cái" => unitCost = 25000
4. Chuẩn hóa tên dự án, mã căn, vật tư khớp Từ điển nghề bên dưới. Nếu trường nào nghe không rõ hoặc suy đoán, thêm tên trường đó vào mảng "uncertainFields".

${params.domainContext}`;
}

export function buildBillScannerPrompt(params: {
  todayISO: string;
  domainContext: string;
}): string {
  return `Bạn là trợ lý kế toán kho máy lọc nước. Hãy đọc ảnh hóa đơn nhập hàng (và ảnh nhãn hàng nếu có) đính kèm, trích xuất chính xác thành JSON.
Hôm nay là ${params.todayISO}.

QUY TẮC:
1. Đọc tên nhà cung cấp (supplier), ngày hóa đơn (dateISO dạng YYYY-MM-DD), tổng tiền ghi trên hóa đơn (billTotal - số nguyên VNĐ).
2. Đọc TẤT CẢ các dòng hàng (items): rawName (tên nguyên văn trên hóa đơn), quantity (số lượng nguyên), unitCost (đơn giá 1 đơn vị bằng số nguyên VNĐ), lineTotal (thành tiền dòng).
3. Nếu dòng nào chữ viết tay khó đọc / bị mờ -> đặt uncertain = true và đưa tên trường vào uncertainFields.
4. KHÔNG bỏ sót dòng, KHÔNG tự làm tròn tổng hóa đơn.

${params.domainContext}`;
}

/** Dự phòng không cần khóa API (mục 3.8): câu lệnh chép sẵn để chủ app dùng trong app Gemini miễn phí rồi dán JSON lại */
export function buildManualGeminiBillPrompt(todayISO: string): string {
  return `Hãy đọc ảnh hóa đơn nhập vật tư máy lọc nước này và CHỈ trả về duy nhất 1 khối JSON (không giải thích thêm) theo đúng mẫu sau (hôm nay ${todayISO}):
{
  "supplier": "Tên cửa hàng / nhà cung cấp",
  "dateISO": "YYYY-MM-DD",
  "billTotal": 1250000,
  "note": "Ghi chú nếu có",
  "items": [
    { "rawName": "Tên hàng trên bill", "quantity": 5, "unitCost": 25000, "lineTotal": 125000, "uncertain": false }
  ],
  "uncertainFields": []
}`;
}

export function buildMachineLabelPrompt(params: { domainContext: string }): string {
  return `Bạn là kỹ thuật viên máy lọc nước. Hãy đọc ảnh chụp tem máy lọc nước hoặc nhãn lõi lọc đính kèm và trả về JSON chính xác.

QUY TẮC:
1. Xác định "subject":
   - "machine_label" nếu là tem thông số máy lọc nước (đọc brand, model, machineType, coreCount, manufactureDate dạng YYYY-MM-DD hoặc YYYY-MM hoặc YYYY).
   - "filter_core" nếu là lõi lọc / màng RO / phụ kiện (đọc brand, filterName, filterGroup, model nếu có).
2. Đối chiếu chính xác với danh sách Model máy phổ biến & Danh mục vật tư bên dưới.
3. Chữ nào bị mờ / không chắc thì đưa tên trường vào "uncertainFields".

${params.domainContext}`;
}

export function buildMessageRewritePrompt(params: {
  originalMessage: string;
  style: MessageRewriteStyle;
  customerContext?: string;
  domainContext: string;
}): string {
  return `Bạn là trợ lý viết tin nhắn Zalo cho thợ dịch vụ máy lọc nước tại Việt Nam.

TIN NHẮN GỐC:
"""
${params.originalMessage}
"""

YÊU CẦU VIẾT LẠI: ${MESSAGE_REWRITE_STYLE_LABELS[params.style]} (${params.style}).
${params.customerContext ? `NGỮ CẢNH KHÁCH: ${params.customerContext}` : ''}

QUY TẮC BẮT BUỘC:
1. Giữ nguyên 100% số tiền, ngày giờ, mã căn và MỌI đường link (https://...) nếu có trong tin gốc — KHÔNG tự bịa giá hoặc thay đổi link.
2. Viết tự nhiên như người thật nhắn Zalo (xưng "em", gọi "anh/chị"), không dùng dấu sao markdown (**), không thêm lời chào máy móc dài dòng.
3. Trả về JSON gồm "rewrittenMessage" và "explanation" ngắn gọn (1 câu).

${params.domainContext}`;
}

export function buildCustomerChatPrompt(params: {
  todayISO: string;
  chatText?: string;
  hasScreenshots: boolean;
  domainContext: string;
}): string {
  const srcDesc = [
    params.chatText ? `NỘI DUNG TIN NHẮN DÁN VÀO:\n"""\n${params.chatText}\n"""` : '',
    params.hasScreenshots ? 'CÓ ĐÍNH KÈM ẢNH CHỤP MÀN HÌNH CHAT ZALO (hãy đọc toàn bộ hội thoại theo thứ tự từ trên xuống).' : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return `Bạn là trợ lý chăm sóc khách hàng cho thợ dịch vụ máy lọc nước. Hôm nay là ngày ${params.todayISO}.

${srcDesc}

QUY TẮC BẮT BUỘC:
1. Tóm tắt cực ngắn yêu cầu của khách vào "summary" (1–2 câu tiếng Việt).
2. Xác định "intent":
   - "hen_lich": khách muốn hẹn ngày/giờ thay lõi, sửa hoặc lắp máy.
   - "bao_hong": máy kêu, rỉ nước, không ra nước, nước yếu, báo lỗi...
   - "hoi_gia": hỏi giá thay lõi / sửa chữa.
   - "hoi_mua_may": hỏi tư vấn / mua máy lọc nước mới.
   - "khac": mục đích khác.
3. Trích xuất customerName, phone (nếu thấy), project, unitCode, requestedDateISO (YYYY-MM-DD tính từ ${params.todayISO}), requestedTimeHHmm (HH:mm), requestedService.
4. Soạn 2–3 câu trả lời gợi ý ("replies") tự nhiên, lịch sự để chủ app gửi Zalo ngay:
   - TUYỆT ĐỐI CHỈ DÙNG ĐÚNG GIÁ có trong GÓI DỊCH VỤ / DANH MỤC VẬT TƯ / DANH MỤC MÁY ĐANG BÁN bên dưới.
   - Nếu khách hỏi món chưa có giá trong danh mục, ghi "em kiểm tra lại giá rồi báo anh/chị ngay" — TUYỆT ĐỐI KHÔNG TỰ BỊA GIÁ.
   - Nếu tồn kho = 0, nhắc khéo khách cần chuẩn bị hàng trước.
5. Nếu thông tin nào không chắc, liệt kê tên trường vào "uncertainFields".

${params.domainContext}`;
}
