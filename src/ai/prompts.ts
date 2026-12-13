import { stripPrivateCustomerTagsFromText } from '../utils/customerTagEngine.ts';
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
  const safeCustomerContext = params.customerContext
    ? stripPrivateCustomerTagsFromText(params.customerContext)
    : '';
  const safeDomainContext = stripPrivateCustomerTagsFromText(params.domainContext);

  return `Bạn là trợ lý viết tin nhắn Zalo cho thợ dịch vụ máy lọc nước tại Việt Nam.

TIN NHẮN GỐC:
"""
${params.originalMessage}
"""

YÊU CẦU VIẾT LẠI: ${MESSAGE_REWRITE_STYLE_LABELS[params.style]} (${params.style}).
${safeCustomerContext ? `NGỮ CẢNH KHÁCH: ${safeCustomerContext}` : ''}

QUY TẮC BẮT BUỘC:
1. Giữ nguyên 100% số tiền, ngày giờ, mã căn và MỌI đường link (https://...) nếu có trong tin gốc — KHÔNG tự bịa giá hoặc thay đổi link.
2. Viết tự nhiên như người thật nhắn Zalo (xưng "em", gọi "anh/chị"), không dùng dấu sao markdown (**), không thêm lời chào máy móc dài dòng.
3. Tuyệt đối KHÔNG nhắc tới các nhãn phân loại nội bộ hay nhận xét riêng tư về khách hàng.
4. Trả về JSON gồm "rewrittenMessage" và "explanation" ngắn gọn (1 câu).

${safeDomainContext}`;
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

export function buildBankTransferReaderPrompt(params: {
  todayISO: string;
  domainContext: string;
}): string {
  return `Bạn là trợ lý kế toán đọc ảnh chụp màn hình chuyển khoản / biến động số dư ngân hàng Việt Nam. Hôm nay là ngày ${params.todayISO}.

NHIỆM VỤ: Trích xuất chính xác thông tin từ ảnh chuyển khoản trả về JSON:
1. "amount": số tiền giao dịch tính bằng VNĐ (số nguyên dương, ví dụ 450000).
2. "content": nguyên văn nội dung chuyển khoản / lời nhắn (giữ nguyên mã căn nếu có, ví dụ "A2.23.08 12/12").
3. "transferDateISO": ngày giao dịch dạng YYYY-MM-DD (nếu ảnh chỉ có dd/mm thì lấy năm của ${params.todayISO}).
4. "transferTimeHHmm": giờ giao dịch HH:mm (nếu thấy).
5. "senderName": tên người chuyển tiền (nếu thấy).
6. "bankName": tên ngân hàng (nếu thấy).
7. "referenceCode": mã giao dịch (nếu thấy).
8. Nếu ảnh mờ hoặc ô nào không chắc chắn, liệt kê tên trường vào "uncertainFields".

${params.domainContext}`;
}

export function buildTdsReaderPrompt(targetFieldLabel?: string): string {
  const targetHint = targetFieldLabel
    ? `Người dùng đang chụp màn hình bút đo cho ô: "${targetFieldLabel}". Hãy đọc chính xác con số ppm hiển thị trên màn hình bút và trả vào "singleReading".`
    : 'Nếu ảnh chụp 1 màn hình bút đo: trả số nguyên vào "singleReading".';
  return `Bạn là trợ lý kỹ thuật đọc con số hiển thị trên màn hình bút đo TDS (đơn vị ppm).
- ${targetHint} (lưu ý nếu màn hình có ký hiệu "x10" thì nhân 10).
- Nếu ảnh mờ hoặc màn hình lóa không rõ số, ghi tên trường vào "uncertainFields".
Trả về JSON đúng schema.`;
}

export function buildReceiptCommentPrompt(params: {
  machineLabel: string;
  replacedSummary?: string;
  tdsAssessmentText?: string;
  tdsNeedsRoCheck?: boolean;
  tdsFunctionalAbnormal?: boolean;
  notes?: string;
  domainContext: string;
}): string {
  const safeDomain = stripPrivateCustomerTagsFromText(params.domainContext);
  const tdsLine = params.tdsAssessmentText || 'Chưa đo chỉ số TDS trong lần này';

  const statusGuidance = params.tdsNeedsRoCheck
    ? '• Hệ thống ghi nhận Nước sau lõi RO cần kiểm tra -> nhẹ nhàng khuyên theo dõi hoặc kiểm tra màng RO lần tới.'
    : params.tdsFunctionalAbnormal
      ? '• Màng RO bình thường, riêng Nước sau cụm lõi chức năng thay đổi nhiều so với mốc trước -> nhận xét màng RO ổn định và ghi chú nhẹ theo dõi cụm lõi chức năng.'
      : '• Hệ thống ghi nhận chỉ số nước ổn định (lưu ý Nước sau cụm lõi chức năng có lõi khoáng/hydrogen nên TDS cao hơn Nước sau lõi RO là bình thường, TUYỆT ĐỐI KHÔNG khuyên thay màng RO chỉ vì Nước sau cụm lõi chức năng cao) -> khen nước ổn định, yên tâm sử dụng.';

  return `Bạn là kỹ thuật viên máy lọc nước lịch sự, chuyên nghiệp. Hãy viết ĐÚNG 1–2 câu ngắn gọn, thân thiện (tiếng Việt, không markdown) về TÌNH TRẠNG MÁY và CHẤT LƯỢNG NƯỚC để in vào mục "Nhận xét tình trạng máy" trên Phiếu dịch vụ gửi khách hàng / chủ nhà.

THÔNG TIN TÌNH TRẠNG MÁY:
- Thiết bị: ${params.machineLabel}
- Đánh giá TDS từ hệ thống: ${tdsLine}

QUY TẮC BẮT BUỘC:
- CHỈ viết 1–2 câu về tình trạng hoạt động của máy và chất lượng nước.
- TUYỆT ĐỐI KHÔNG nhắc tên vật tư/lõi lọc cụ thể.
- TUYỆT ĐỐI KHÔNG nhắc giá tiền, số tiền, giá vốn hay chi phí nào.
- Tuyệt đối không nhắc nhãn phân loại nội bộ hay thông tin riêng tư.
- Tuân theo đúng đánh giá TDS từ hệ thống ở trên:
  ${statusGuidance}

${safeDomain}`;
}

export function buildTroubleshooterPrompt(params: {
  symptoms: string[];
  description?: string;
  machineInfo?: string;
  coreAgesInfo?: string;
  machineHistory?: string;
  pastTroubleshootingLogs?: string;
  defaultCoreMaterialsText?: string;
  catalogWithStock: string;
  domainContext: string;
}): string {
  return `Bạn là chuyên gia kỹ thuật sửa chữa máy lọc nước RO / Nóng lạnh / ION kiềm tại Việt Nam.

TRIỆU CHỨNG KHÁCH BÁO:
- Triệu chứng chọn nhanh: ${params.symptoms.join(', ') || 'Chưa chọn'}
- Mô tả thêm: ${params.description || 'Không có'}
- Thông tin máy: ${params.machineInfo || 'Chưa rõ model'}
- Tuổi lõi hiện tại: ${params.coreAgesInfo || 'Chưa rõ mốc thay lõi'}
- Lịch sử làm máy này: ${params.machineHistory || 'Chưa có lịch sử'}

SỔ TAY SỰ CỐ ĐÃ GẶP TRƯỚC ĐÂY (THAM KHẢO):
${params.pastTroubleshootingLogs || '(Chưa có ca cũ tương tự)'}
${params.defaultCoreMaterialsText ? `\nVẬT TƯ MẶC ĐỊNH KHI THAY LÕI (ƯU TIÊN GỢI Ý KHI CẦN THAY LÕI THÔ HOẶC MÀNG RO):\n${params.defaultCoreMaterialsText}\n` : ''}
DANH MỤC VẬT TƯ HIỆN CÓ TRONG APP (KÈM ID VÀ TỒN KHO):
${params.catalogWithStock}

YÊU CẦU BẮT BUỘC:
1. Tóm tắt ngắn 1 câu vào "summary".
2. Đưa ra 2–3 nguyên nhân khả dĩ nhất vào "causes" (mỗi nguyên nhân có title, likelihood: cao/trung_binh/thap, và checkSteps hướng dẫn kiểm tra từng bước tại nhà khách).
3. Gợi ý các vật tư nên mang theo vào "recommendedMaterials":
   - TUYỆT ĐỐI CHỈ CHỌN từ DANH MỤC VẬT TƯ HIỆN CÓ TRONG APP ở trên, điền đúng "materialId" và "materialName" y nguyên như danh sách! KHÔNG tự bịa vật tư không có trong danh mục.
4. Nếu thiếu thông tin máy/lịch sử, ghi vào "uncertainFields".

${params.domainContext}`;
}

export function buildMorningBriefingPriorityPrompt(params: {
  todayISO: string;
  summaryLines: string;
}): string {
  return `Bạn là trợ lý điều phối công việc cho thợ dịch vụ máy lọc nước. Hôm nay là ngày ${params.todayISO}.

TỔNG HỢP SỐ LIỆU SÁNG NAY:
${params.summaryLines}

YÊU CẦU: Viết ĐÚNG 1–2 câu tiếng Việt cực ngắn gọn, tự nhiên, thực tế để gợi ý "Ưu tiên hôm nay" (ví dụ: chú ý mua hàng thiếu trước khi đi hẹn, ưu tiên đòi nợ hoặc gọi khách quá hạn / kiểm tra màng RO). Không dùng markdown (**), không nhắc lại toàn bộ số liệu. Trả về JSON { "priorityMessage": "..." }.`;
}

export function buildCareMessagePrompt(params: {
  careContext: string;
  defaultDraft: string;
  roleLabel: string;
  domainContext: string;
}): string {
  const safeCareContext = stripPrivateCustomerTagsFromText(params.careContext);
  const safeDraft = stripPrivateCustomerTagsFromText(params.defaultDraft);
  const safeDomain = stripPrivateCustomerTagsFromText(params.domainContext);

  return `Bạn là trợ lý chăm sóc khách hàng của dịch vụ máy lọc nước tại nhà.

NGỮ CẢNH KHÁCH HÀNG:
- Đối tượng: ${params.roleLabel}
- Chi tiết: ${safeCareContext}
- Bản nháp chuẩn của app:
"""
${safeDraft}
"""

YÊU CẦU:
1. Viết lại 1 tin nhắn Zalo riêng cho khách này, tự nhiên như người thật nhắn (xưng "em", gọi "anh/chị"), đúng giọng văn trong Hồ sơ của tôi bên dưới.
2. Phân biệt rõ Chủ nhà (nhấn mạnh bền máy, nước sạch lâu dài) vs Khách thuê (ngắn gọn, tiết kiệm, nhanh).
3. Giữ nguyên 100% số tiền, mã căn, ngày tháng, STK ngân hàng nếu có trong bản nháp — TUYỆT ĐỐI không bịa giá. Không dùng dấu sao markdown (**).
4. Tuyệt đối KHÔNG nhắc tới các nhãn phân loại nội bộ hay nhận xét riêng tư về khách hàng.
5. Trả về JSON { "message": "..." }.

${safeDomain}`;
}

export function buildCustomerTagBatchPrompt(params: {
  items: Array<{ apartmentId: string; summary: string }>;
}): string {
  const listText = params.items
    .map((it) => `- apartmentId="${it.apartmentId}": ${it.summary}`)
    .join('\n');
  return `Bạn là trợ lý phân loại khách hàng cho dịch vụ máy lọc nước. Đọc danh sách ghi chú của từng căn hộ sau và CHỈ gắn 2 nhãn nếu có dấu hiệu rõ ràng:
- "khach_so_gia": khách hỏi so sánh giá nhiều nơi, chê đắt, mặc cả.
- "tiem_nang_mua_may": khách hỏi mua máy mới, muốn đổi máy, máy cũ hư nhiều nên nâng cấp.
Nếu không có dấu hiệu rõ ràng thì trả mảng rỗng [].

DANH SÁCH CĂN HỘ:
${listText}

Trả về JSON đúng schema { "results": [{ "apartmentId": "...", "aiTags": [...] }] }.`;
}

export function buildStatsVoiceQueryPrompt(params: {
  question: string;
  todayISO: string;
}): string {
  return `Bạn là bộ dịch câu hỏi tiếng Việt sang truy vấn số liệu có cấu trúc cho app Quản Lý Máy Lọc Nước. Hôm nay là ngày ${params.todayISO} (năm ${params.todayISO.slice(0, 4)}, tháng ${Number(params.todayISO.slice(5, 7))}).

CÂU HỎI CỦA CHỦ APP: "${params.question}"

DANH SÁCH CHỈ SỐ ĐƯỢC PHÉP (CHỈ CHỌN 1):
- "profit_revenue_summary": hỏi doanh thu, tiền thu, vốn, lợi nhuận, lãi, số việc làm được.
- "top_materials_used": hỏi lõi lọc / vật tư nào dùng nhiều nhất, bán chạy nhất.
- "top_customers": hỏi khách hàng / căn hộ nào làm nhiều nhất, chi nhiều tiền nhất.
- "best_customer_source": hỏi nguồn khách nào hiệu quả nhất (Zalo, Facebook, giới thiệu...).
- "best_social_group": hỏi nhóm đăng bài nào (nhóm Zalo / nhóm Facebook cư dân) ra khách nhiều nhất, hiệu quả nhất.
- "unpaid_receivables": hỏi còn bao nhiêu tiền chưa thu, khách nào còn nợ.
- "machine_sales_count": hỏi bán được bao nhiêu máy lọc nước mới, doanh thu bán máy.
- "commission_owed": hỏi còn nợ bao nhiêu hoa hồng người giới thiệu.
- "unsupported": MỌI câu hỏi khác ngoài danh sách trên (ví dụ thời tiết, chứng khoán, dự báo tương lai, hỏi thông tin không có trong app...).

KỲ THỜI GIAN ("periodType"):
- "this_month", "last_month", "specific_month" (điền periodValue="YYYY-MM", ví dụ "tháng 11" -> "${params.todayISO.slice(0, 4)}-11"), "this_quarter", "this_year", "specific_year" (periodValue="YYYY"), "all_time".

Trả về JSON đúng schema, KHÔNG tự tính toán số liệu.`;
}

export function buildKnowledgeQaPrompt(params: {
  question: string;
  snippetsText: string;
}): string {
  return `Bạn là trợ lý tra cứu Sổ tay & Kỹ thuật cho thợ máy lọc nước.

CÂU HỎI: "${params.question}"

DỮ LIỆU CÓ THẬT TRONG APP (KÈM MÃ NGUỒN):
${params.snippetsText || '(KHÔNG CÓ MỤC NÀO KHỚP TRONG DỮ LIỆU APP)'}

QUY TẮC TUYỆT ĐỐI:
1. CHỈ trả lời dựa trên các mục trong DỮ LIỆU CÓ THẬT TRONG APP ở trên. TUYỆT ĐỐI KHÔNG tự bịa giá, mã lõi hay lịch sử không có trong dữ liệu.
2. Nếu dữ liệu phía trên trống hoặc không chứa thông tin để trả lời câu hỏi, đặt "found": false và trả lời rõ ràng: "Trong Sổ tay, danh mục và lịch sử app hiện chưa có dữ liệu về nội dung này."
3. Liệt kê chính xác các mã nguồn đã dùng (ví dụ "notebook:...", "material:...", "apartment:...") vào "citedSourceKeys".
Trả về JSON đúng schema.`;
}

export function buildReportCommentaryPrompt(params: {
  reportType: 'stats' | 'inventory';
  periodLabel: string;
  aggregatedMetricsText: string;
}): string {
  return `Bạn là cố vấn kinh doanh cho chủ dịch vụ máy lọc nước tại nhà.
Dưới đây là SỐ LIỆU TỔNG HỢP của ${params.reportType === 'stats' ? 'Báo cáo Thống kê' : 'Báo cáo Kho vật tư'} kỳ ${params.periodLabel}:

${params.aggregatedMetricsText}

YÊU CẦU:
1. "summary": 1–2 câu tổng quan sắc bén (tăng/giảm, tình hình chung).
2. "highlights": 2–3 điểm sáng / cảnh báo nổi bật (nguồn khách hiệu quả, tỷ lệ thay full, công nợ, hoặc hàng bán chạy / tồn lâu).
3. "actionItems": 2–3 việc cụ thể nên làm ngay tháng tới (vật tư nên nhập, nhóm khách nên đẩy mạnh, thu hồi công nợ...).
Viết ngắn gọn, thực chiến, không dùng markdown (**). Trả về JSON đúng schema.`;
}
