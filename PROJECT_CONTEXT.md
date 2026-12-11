# APP QUẢN LÝ DỊCH VỤ MÁY LỌC NƯỚC (PWA OFFLINE)

## QUY TẮC BẮT BUỘC CHO AI LẬP TRÌNH
- Đọc file này trước mỗi nhiệm vụ. Mỗi lần chỉ làm 1 chặng; trình bày kế hoạch ngắn để chủ app duyệt trước khi viết code; xong thì dừng để chủ app kiểm tra.
- KHÔNG BAO GIỜ ghi khóa API vào mã nguồn, .env hay bất kỳ file nào. Khóa chỉ nhập qua màn hình Cài đặt, lưu IndexedDB, loại khỏi file sao lưu JSON.
- KHÔNG in dữ liệu khách hàng (tên, SĐT, địa chỉ, mã căn) ra chat, log, terminal. Kiểm thử với file Excel thật chỉ in số tổng hợp.
- KHÔNG commit *.xlsx, *.xls, *.csv, *sao-luu*.json, *backup*.json, .env*. Trước mỗi lần push chạy `git status` và báo lại danh sách file.
- Giao diện tiếng Việt, chữ to, nút lớn, dùng 1 tay, tối ưu màn hình dọc Samsung S20 FE, chạy tốt trên iPhone.
- Sau mỗi chặng: `npm run build` không lỗi, rồi cập nhật mục "Tiến độ" trong file này.

## 1. Thông tin chung
- Mục tiêu: PWA cho người làm dịch vụ máy lọc nước tại nhà (thay lõi, sửa chữa, lắp đặt, tư vấn bán máy).
- Offline 100%: dữ liệu trong IndexedDB (Dexie), không máy chủ, không đăng nhập. Chỉ tính năng AI cần mạng (offline thì ẩn).
- Công nghệ: React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + lucide-react + dexie + dexie-react-hooks + xlsx (SheetJS) + vite-plugin-pwa.
- GitHub: https://github.com/daihoangcnmt-eng/app-may-loc-nuoc
- Chạy thật: https://daihoangcnmt-eng.github.io/app-may-loc-nuoc/ (nhánh gh-pages, base './')
- File Excel thật "QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx" nằm trong thư mục dự án, đã chặn trong .gitignore. Dữ liệu khách chỉ vào app khi chủ app bấm "Nhập Excel" trên điện thoại.

## 2. Cấu trúc hiện có
- index.html, vite.config.ts (base './', PWA manifest + Workbox precache), tsconfig.json, package.json, .gitignore
- public/: icon.svg, icon-192.png, icon-512.png
- src/types/models.ts: Apartment, Machine, Contact, Job, Material, ServicePackage, Referrer, MessageTemplate, NotebookEntry, InventoryItem, MergeCandidate, AppSettings
- src/db/database.ts: MayLocNuocOfflineDB, 12 bảng + khởi tạo dữ liệu mặc định
- src/data/defaultCatalog.ts: 32 vật tư (Lõi thô 1-2-3, Lõi RO, Cụm chức năng 5-10, Phụ kiện; giá nhập mới nhất + giá tham khảo); 6 gói mẫu (3 gói lẻ/công lắp đặt + thay toàn bộ lõi Karofi 1.800.000đ, Kangaroo 1.800.000đ, Sunhouse 1.600.000đ – ưu tiên gợi ý Chủ nhà); 5 mẫu tin nhắn (Nhắc Chủ nhà, Nhắc Khách thuê, Báo Chủ nhà khi căn cho thuê đến hạn RO/Chức năng, Báo giá chi tiết, Chào khách thuê mới); cài đặt mặc định: Lõi thô 9 tháng, Cụm chức năng 18 tháng, RO 24 tháng; nhắc lần 2 sau 3 ngày, dừng sau 7 ngày; hoa hồng mặc định 45.000đ hoặc 15%.
- src/utils/format.ts (tiền 300.000đ, ngày dd/mm/yyyy, nhãn tiếng Việt), storage.ts (persist), backup.ts (sao lưu/khôi phục JSON 12 bảng)
- src/components/BottomNav.tsx (Hôm nay, Căn hộ, + Tạo việc, Thống kê, Thêm), CatalogManager.tsx (bảng giá vật tư + gói mẫu), SettingsView.tsx (bảo vệ dữ liệu, sao lưu gần nhất, dung lượng, sao lưu/khôi phục, hướng dẫn tránh mất dữ liệu, sửa chu kỳ/nhắc/hoa hồng)
- src/App.tsx: khung 5 tab, trạng thái Online/Offline & Bảo vệ dữ liệu

## 3. Quy tắc nghiệp vụ
### 3.1 Chủ nhà / Khách thuê
- Mỗi căn lưu riêng Chủ nhà (kể cả không ở) và Người đang thuê (+ lịch sử người thuê).
- Chủ nhà: gợi ý gói thay toàn bộ + tin nêu lợi ích đồng bộ. Khách thuê: gợi ý gói 3 lõi thô + tin ngắn gọn.
- Căn khách thuê đến hạn RO hoặc Cụm chức năng → mục "Cần liên hệ chủ nhà" trên Hôm nay.
- Khách thuê chuyển đi / người mới đến → nhắc liên hệ cả chủ nhà và người thuê mới.
### 3.2 Nhắc thay lõi (tối đa 2 lần/đợt)
- Bấm "Đã nhắc lần 1" → ẩn. Sau 3 ngày chưa có việc mới → hiện "Nhắc lần 2". Đủ 7 ngày từ lần 1 vẫn chưa có việc → tự dừng đợt, chuyển vào "Đã dừng nhắc" (xem lại được). Đợt sau / nhóm lõi khác vẫn nhắc bình thường.
- Nút: "Khách đã hẹn" (tạo việc trạng thái Hẹn), "Không có nhu cầu" (dừng đợt), "Hoãn nhắc" (1 tuần / 1 tháng).
- Mốc tính hạn ưu tiên: lần thay qua mình > lần thay do người khác (nhập ước tính tháng/năm hoặc năm) > ngày mua máy (ghi "ước tính").
- Máy thiếu mốc RO / Cụm chức năng → "Cần kiểm tra"; trang máy hiện câu gợi ý: "Anh/chị mua máy khoảng khi nào, lần gần nhất thay lõi là khi nào ạ?"
### 3.3 Người giới thiệu & Hoa hồng
- Danh bạ người giới thiệu (tên, SĐT/Zalo, hoa hồng riêng hoặc mặc định 45.000đ / 15% giá thu). Trạng thái "Chưa trả"/"Đã trả" + ngày trả; tổng khách, doanh thu mang lại, tổng hoa hồng, còn nợ.
- Lưu người giới thiệu vĩnh viễn trên hồ sơ; khách quay lại thì HỎI lại có tính hoa hồng không (không tự tính).
### 3.4 Zalo, SĐT & Nguồn khách
- Ô riêng "Tên Zalo". Nút Mở Zalo: có SĐT → zalo.me/<SĐT>; chưa có → chép Tên Zalo, báo "Đã chép tên Zalo — dán vào ô tìm kiếm", mở app Zalo. Cạnh đó luôn có nút "Chép tin nhắn".
- KHÔNG dùng công cụ auto Zalo cá nhân. Làm "Nhắn 2 chạm" (soạn tin cá nhân hóa + chép + mở chat) và "Nhắc hàng loạt" (lần lượt từng khách, nút "Đã nhắc ✓ → Khách tiếp theo", tự đánh dấu lần nhắc). Android thêm nút Chia sẻ (Web Share API). Zalo OA/ZNS để sau.
- Việc chuyển "Đã xong" mà khách chưa có SĐT → ô nhắc nhập SĐT (bỏ qua được).
- Nguồn khách: Quảng cáo Zalo, Quảng cáo Facebook, Zalo tự nhắn, Facebook tự nhắn, Người giới thiệu, Zalo (chưa rõ quảng cáo), Facebook (chưa rõ quảng cáo), Khác.
### 3.5 Thống kê tháng
- Chỉ tính việc "Đã xong", gom theo tháng của Ngày thi công (trống lấy Ngày liên hệ).
- Doanh thu, Vốn, Hoa hồng, Lợi nhuận, Số việc, Khách mới/quay lại. Phân tích theo Chủ nhà/Khách thuê/Chưa rõ (số việc, tỷ lệ thay toàn bộ, lợi nhuận TB) và theo Nguồn khách.
### 3.6 Đọc file Excel thật
- Trang tính 1: 25 cột A–Y, 128 dòng dữ liệu + 6 dòng trống chỉ có checkbox FALSE (bỏ qua). Trang tính 2: Sổ tay. Trang tính 3: Bảng giá + Tồn kho (dùng làm tồn đầu kỳ).
- Cột "Khách thuê" (TRUE/FALSE) thực chất = "Có người giới thiệu".
- 4 dòng đã xong có "Uyên" + chiết khấu 45.000đ: cột "Giá vật tư (nhập)" là công thức =90000+45000 → tách Vốn 90.000đ + Hoa hồng 45.000đ (Đã trả), lợi nhuận giữ đúng 165.000đ (khớp Excel).
- Đưa vào "Cần kiểm tra": dòng TRUE thiếu hoa hồng; 3 dòng chưa "Đã xong" mà có tiền; ngày thi công < ngày liên hệ / lệch năm; thiếu STT; dòng xong thiếu lõi; báo giá dạng chữ; vật tư thiếu giá nhập; nghi trùng mã căn (chuẩn hóa dạng A2.23.08, KHÔNG tự gộp, chờ xác nhận); căn chưa rõ Chủ/Thuê; khách chưa có SĐT; máy thiếu mốc RO/CN.
- Chống nhập trùng: đã có dữ liệu → cảnh báo, chọn "Hủy" hoặc "Xóa hết rồi nhập lại" (tự tải sao lưu JSON trước khi xóa).
- Việc cũ nhập từ Excel KHÔNG trừ kho.
### 3.7 Kho vật tư
- Bảng mới: StockMovement (nhập/xuất/điều chỉnh, gắn jobId hoặc receiptId), PurchaseReceipt (ảnh bill nén, NCC, ngày, tổng), MaterialAlias (tên trên bill → vật tư). ServicePackage thêm danh sách thành phần vật tư. InventoryItem thêm ngưỡng tối thiểu.
- Việc "Đã xong" → tự trừ kho; sửa/hủy việc → tự hoàn kho; tồn âm → không chặn, đưa vào "Cần kiểm tra". Vốn theo giá nhập bình quân.
- Nhắc sắp hết = ngưỡng tối thiểu + dự báo (tốc độ dùng 90 ngày + việc đã hẹn + máy đến hạn 30 ngày tới), hiện trên Hôm nay. Nút "Tạo danh sách đi mua" (chép gửi Zalo NCC).
- Báo cáo tháng: Nhập–Xuất–Tồn (SL & tiền), top dùng nhiều, hàng tồn >90 ngày, kiểm kho & chênh lệch. Ngày 1 hàng tháng hiện nhắc khi mở app.
### 3.8 AI (Google Gemini)
- Gọi thẳng Gemini API từ trình duyệt bằng khóa MIỄN PHÍ do chủ app nhập trong Cài đặt (IndexedDB, không vào GitHub, không vào sao lưu). Bản miễn phí có thể dùng dữ liệu để huấn luyện nên: chỉ gửi ảnh bill nhà cung cấp và dữ liệu ẩn danh; KHÔNG gửi tên/SĐT/địa chỉ/mã căn; giọng nói phải che mã căn & tên trước khi gửi rồi điền lại trên máy.
- Không gắn cứng tên mô hình: tải danh sách mô hình theo khóa, mặc định mô hình nhẹ, nút "Đọc lại kỹ hơn" dùng mô hình Pro. Đầu ra JSON theo schema.
- Lỗi vượt hạn mức (429) hoặc offline → hàng chờ "Chờ nhận diện", tự thử lại.
- Dự phòng không cần khóa: "Đọc bill bằng app Gemini" (chép câu lệnh → dùng app Gemini → dán JSON vào ô "Dán kết quả").
- Lớp trung gian AIProvider để sau đổi sang khóa trả phí hoặc Claude. Màn hình "Mức dùng AI tháng này".
- Nhập bill: chụp bill (+ ảnh nhãn hàng) → nén ~300KB → AI trả NCC, ngày, tổng, các dòng (tên trên bill, vật tư khớp, SL, đơn giá) → Xem trước xanh (chắc chắn)/vàng (cần xác nhận)/đỏ (mặt hàng mới) + đối chiếu tổng bill → người dùng xác nhận mới lưu → cộng kho, cập nhật giá nhập, lưu alias.
- Tính năng AI khác: viết tin nhắn theo giọng điệu, dán tin khách trả lời → đề xuất tạo việc/hẹn, nhập việc bằng giọng nói, đọc tem máy/hóa đơn để lấy mốc mua, AI nhận xét báo cáo tháng (chỉ số tổng hợp), chẩn đoán sự cố theo triệu chứng.

## 4. Tiến độ
- [x] Chặng 1: PWA offline, IndexedDB 12 bảng, Persistent Storage, 32 vật tư + 6 gói, Cài đặt, Sao lưu/Khôi phục, khung 5 tab. Đã lên GitHub Pages.
- [ ] Chặng 2: Nhập Excel thông minh (Xem trước, chống nhập trùng, tồn đầu kỳ từ Trang tính 3, Sổ tay từ Trang tính 2, script kiểm thử khớp 100% chỉ in số tổng hợp).
- [ ] Chặng 3: Hôm nay (quá hạn/7/30 ngày, nhắc 2 lần, Cần liên hệ chủ nhà, lịch thi công, đợi phản hồi) + Tạo/sửa việc nhanh (chọn vật tư) + Zalo/Gọi/Bản đồ/Chép tin + Nhắn 2 chạm + Nhắc hàng loạt.
- [ ] Chặng 4: Khách & Căn hộ, Người giới thiệu & Hoa hồng, Thống kê tháng, Tin nhắn mẫu, Sổ tay, Cần kiểm tra, Xuất Excel sao lưu, nhắc sao lưu hàng tuần.
- [ ] Chặng 5: Kho (nhập tay, thành phần gói, tự trừ/hoàn kho, giá bình quân, nhắc sắp hết, báo cáo tháng, kiểm kho).
- [ ] Chặng 6: AI Gemini (Cài đặt khóa, nhập bill bằng ảnh, giọng nói, viết tin, đọc tin khách, đọc tem máy, nhận xét báo cáo).
- [ ] Chặng 7: Kiểm tra tổng thể & tối ưu trên Samsung S20 FE / iPhone.
