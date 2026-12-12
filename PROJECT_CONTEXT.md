# APP QUẢN LÝ DỊCH VỤ MÁY LỌC NƯỚC (PWA OFFLINE)

## QUY TẮC BẮT BUỘC CHO AI LẬP TRÌNH
- Đọc file này trước mỗi nhiệm vụ. Làm trọn từng chặng, tự quyết các chi tiết kỹ thuật hợp lý, chỉ hỏi khi thật sự cần chủ app quyết định nghiệp vụ.
- ĐƯỢC đọc trực tiếp file Excel thật và hiển thị dữ liệu khi cần để làm đúng.
- AI trong app (Gemini) ĐƯỢC gửi đầy đủ thông tin khách (tên, mã căn, lịch sử) để viết tin nhắn và xử lý chính xác. Bỏ cơ chế che/ẩn danh.
- Chỉ giữ 2 điều: (a) không commit *.xlsx, *.xls, *.csv, file sao lưu .json, .env* lên GitHub; (b) khóa API chỉ nhập qua Cài đặt, không ghi vào mã nguồn.
- Giao diện tiếng Việt, chữ to, nút lớn, dùng 1 tay, tối ưu Samsung S20 FE.
- Xong mỗi chặng: npm run build không lỗi, cập nhật mục Tiến độ, commit, push main, deploy gh-pages.

## 1. Thông tin chung
- Mục tiêu: PWA cho người làm dịch vụ máy lọc nước tại nhà (thay lõi, sửa chữa, lắp đặt, tư vấn bán máy).
- Offline 100%: dữ liệu trong IndexedDB (Dexie), không máy chủ, không đăng nhập. Chỉ tính năng AI cần mạng (offline thì ẩn).
- Công nghệ: React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + lucide-react + dexie + dexie-react-hooks + xlsx (SheetJS) + vite-plugin-pwa.
- GitHub: https://github.com/daihoangcnmt-eng/app-may-loc-nuoc
- Chạy thật: https://daihoangcnmt-eng.github.io/app-may-loc-nuoc/ (nhánh gh-pages, base './')
- File Excel thật "QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx" nằm trong thư mục dự án, đã chặn trong .gitignore. Dữ liệu khách chỉ vào app khi chủ app bấm "Nhập Excel" trên điện thoại.

## 2. Cấu trúc hiện có
- `index.html`, `vite.config.ts` (base `'./'`, PWA manifest + Workbox `registerType: 'prompt'`, gắn `Phiên bản: <chặng> – <commit> – <giờ build>`), `tsconfig.json`, `package.json`, `.gitignore`.
- `public/`: `icon.svg`, `icon-192.png`, `icon-512.png`.
- `src/types/models.ts`: 15 bảng dữ liệu (`Apartment`, `Machine`, `Contact`, `Job`, `JobPhoto`, `Material`, `ServicePackage`, `Referrer`, `MessageTemplate`, `NotebookEntry`, `InventoryItem`, `StockMovement`, `ReminderCycle`, `MergeCandidate`, `AppSettings`), toàn bộ bảng nghiệp vụ hỗ trợ `SyncMeta` (`updatedAt`, `deviceId`, `deleted`).
- `src/db/database.ts`: `WaterPurifierDB` (**Dexie v6**, 15 bảng), hook `creating`/`updating` tự gắn UTC `updatedAt`/`deviceId` (có cờ `runWithRemoteSyncContext` chống vòng lặp đồng bộ) + khởi tạo dữ liệu mặc định.
- `src/data/defaultCatalog.ts` & `src/data/machinePresets.ts`: 32 vật tư (Lõi thô 1-2-3, Lõi RO, Cụm chức năng 5-10, Phụ kiện); 6 gói mẫu (3 gói lẻ/công lắp đặt + 3 gói thay toàn bộ lõi ưu tiên Chủ nhà); **6 mẫu tin nhắn** (Nhắc Chủ nhà, Nhắc Khách thuê, Báo Chủ nhà khi căn cho thuê đến hạn RO/Chức năng, Báo giá chi tiết, Chào khách thuê mới, Xác nhận lịch hẹn); 27 gợi ý model máy; cài đặt mặc định (Lõi thô 9th, CN 18th, RO 24th; nhắc 3/7 ngày; hoa hồng 45.000đ hoặc 15%; giờ làm việc 08:00–20:00).
- `src/utils/`: `format.ts`, `storage.ts`, `backup.ts`, `excelImporter.ts`, `importPersistence.ts`, `dueEngine.ts`, `reminderActions.ts`, `messaging.ts`, `zalo.ts`, `textClean.ts`, `apartmentLogic.ts`, `apartmentActions.ts`, `reviewEngine.ts`, `scheduler.ts`, `calendar.ts`, `photoUtils.ts`, `pwaUpdate.ts`, `appVersion.ts`, `uuid.ts`, `uuidMigration.ts`, `uuidMigrationRunner.ts`, `googleAuth.ts`, `driveClient.ts`, `syncMerge.ts`, `syncEngine.ts`, `driveBackupLogic.ts`, `driveBackup.ts`, `statsEngine.ts`, `referrerActions.ts`.
- `src/components/`: `BottomNav.tsx` (5 tab: Hôm nay, Căn hộ, + Tạo việc, Thống kê, Thêm), `TodayView.tsx`, `ScheduleView.tsx`, `ApartmentsView.tsx`, `ApartmentDetailView.tsx`, `ApartmentFormModal.tsx`, `MergeApartmentsModal.tsx`, `MachineFormModal.tsx`, `QuickJobForm.tsx`, `MessageSheet.tsx`, `BatchReminderModal.tsx`, `PhotoCaptureModal.tsx`, `PhotoGallery.tsx`, `ReviewCenterView.tsx`, `ReferrersView.tsx`, `StatsView.tsx`, `CatalogManager.tsx`, `ExcelImportView.tsx`, `SettingsView.tsx`, `GoogleSyncSection.tsx`, `InitialMergeModal.tsx`, `RestoreBackupModal.tsx`.
- `src/App.tsx`: khung 5 tab, trạng thái Online/Offline, Đồng bộ Drive, cảnh báo lệch giờ, Bảo vệ dữ liệu & cập nhật PWA.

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
- Logic mở Zalo tách riêng tại `src/utils/zalo.ts`, cách mở lưu trong Cài đặt (chốt theo kết quả thử thực tế trên Samsung S20 FE: C ✓, D ✓, E ✓ bấm thêm 1 lần, A ✗, B ✗):
  + Có SĐT (Android): mặc định cách **C** (`intent://zalo.me/<SĐT>`); nếu không chuyển sang Zalo trong **1,5 giây** tự chuyển sang cách **D** (`https://zalo.me/<SĐT>`).
  + Có SĐT (iPhone): cách **D** (`https://zalo.me/<SĐT>`).
  + Chưa có SĐT: nút chính **"Chia sẻ qua Zalo"** (F – Web Share API); nút phụ **"Chép tên + mã căn & mở Zalo"** dùng cách **E** (`zalo://`). Thiết bị không hỗ trợ Web Share thì nút phụ thành nút chính. Bỏ A và B khỏi lựa chọn mặc định (vẫn giữ trong trang thử).
  + SĐT chuẩn hóa: bỏ khoảng trắng/dấu chấm/gạch, đổi `+84` thành `0`.
- Ô riêng "Tên Zalo" (ghi chú "nên giống tên gợi nhớ trong Zalo", có nút "Dùng mẫu tự động"). Cài đặt có mục "Mẫu tên gợi nhớ Zalo" (mặc định `{ten} {ma_can}`, chọn nhanh `{ten} {ma_can}` / `{ma_can} {ten}` / `{ma_can}`, chọn chuẩn hóa `A2.23.08` hay giữ nguyên dữ liệu, có xem trước với 1 khách thật). Khi khách chưa có SĐT: nếu ô Tên Zalo trống tự dùng từ khóa theo mẫu, thông báo `"Đã chép '...' — dán vào ô tìm kiếm Zalo"`.
- Trang "Thử mở Zalo" (A–F) thu gọn vào mục **"Nâng cao"** ở cuối Cài đặt, có ghi chú kết quả thử trên S20 FE.
- KHÔNG dùng công cụ auto Zalo cá nhân. Khung "Nhắn 2 chạm" & chế độ "Nhắc hàng loạt":
  + Khách CÓ SĐT: nút to nhất **[Mở chat Zalo]** (tự chép tin trước), dưới là **[Chép tin]**, **[Chia sẻ]**, **[Gọi]**.
  + Khách CHƯA có SĐT: nút to nhất **[Chia sẻ qua Zalo]** (khi hỗ trợ Web Share) kèm gợi ý *"Chọn khách trong danh sách gần đây hoặc dán tên để tìm"*, dưới là **[Chép "tên + mã căn" & mở Zalo]** và **[Chép tin nhắn]**, kèm mẹo & nút **"Nhập SĐT ngay"** (lưu xong tự chuyển sang chế độ mở chat theo SĐT).
- Làm sạch nội dung tin nhắn (`src/utils/textClean.ts`): bỏ khoảng trắng thừa trước dấu phẩy/chấm, gộp khoảng trắng đôi, mở rộng tiền tố hành chính (`q`/`q7` → `Quận ...`, `p` → `Phường ...`, `tp` → `TP.`, `tx` → `TX.`), chỉ viết hoa chữ cái đầu tên riêng địa danh, giữ nguyên `TDM`, `HCM`, `NOXH`, `CC` và mã căn.
- Việc chuyển "Đã xong" mà khách chưa có SĐT → ô nhắc nhập SĐT (bỏ qua được).
- Nguồn khách: Quảng cáo Zalo, Quảng cáo Facebook, Zalo tự nhắn, Facebook tự nhắn, Người giới thiệu, Zalo (chưa rõ quảng cáo), Facebook (chưa rõ quảng cáo), Khác.
### 3.5 Thống kê tháng
- Chỉ tính việc "Đã xong", gom theo tháng của Ngày thi công (trống lấy Ngày liên hệ).
- Doanh thu, Vốn, Hoa hồng, Lợi nhuận, Số việc, Khách mới/quay lại. Phân tích theo Chủ nhà/Khách thuê/Chưa rõ (số việc, tỷ lệ thay toàn bộ, lợi nhuận TB) và theo Nguồn khách.
### 3.6 Đọc file Excel thật
- Trang tính 1: 25 cột A–Y, 128 dòng dữ liệu + 6 dòng trống chỉ có checkbox FALSE (bỏ qua). Trang tính 2: Sổ tay. Trang tính 3: Bảng giá + Tồn kho (dùng làm tồn đầu kỳ).
- Cột "Khách thuê" (TRUE/FALSE) thực chất = "Có người giới thiệu".
- 4 dòng đã xong có "Uyên" + chiết khấu 45.000đ: cột "Giá vật tư (nhập)" là công thức =90000+45000 → tách Vốn 90.000đ + Hoa hồng 45.000đ (Đã trả), lợi nhuận giữ đúng 165.000đ (khớp Excel).
- Đưa vào "Cần kiểm tra" (áp dụng ở Chặng 4, chia 2 nhóm):
  + **"Cần sửa ngay"** (lỗi dữ liệu thật): nghi trùng mã căn (chuẩn hóa dạng A2.23.08, KHÔNG tự gộp, chờ xác nhận); ngày thi công < ngày liên hệ / lệch năm; 3 dòng chưa "Đã xong" mà có tiền; dòng TRUE thiếu hoa hồng; vật tư thiếu giá nhập; báo giá dạng chữ; thiếu STT; dòng xong thiếu lõi; nhắc tên người giới thiệu.
  + **"Bổ sung dần"**: khách chưa có SĐT; căn chưa rõ Chủ/Thuê; máy thiếu mốc RO/CN — không hiện thành danh sách dài, mà app hỏi đúng lúc (khi mở căn, khi hoàn thành việc, khi nhắc thay lõi).
- Chống nhập trùng: đã có dữ liệu → cảnh báo, chọn "Hủy" hoặc "Xóa hết rồi nhập lại" (tự tải sao lưu JSON trước khi xóa).
- Việc cũ nhập từ Excel KHÔNG trừ kho.
### 3.7 Kho vật tư
- Bảng mới: StockMovement (nhập/xuất/điều chỉnh, gắn jobId hoặc receiptId), PurchaseReceipt (ảnh bill nén, NCC, ngày, tổng), MaterialAlias (tên trên bill → vật tư). ServicePackage thêm danh sách thành phần vật tư. InventoryItem thêm ngưỡng tối thiểu.
- Việc "Đã xong" → tự trừ kho; sửa/hủy việc → tự hoàn kho; tồn âm → không chặn, đưa vào "Cần kiểm tra". Vốn theo giá nhập bình quân. **Lưu ý:** chỉ trừ kho cho các việc hoàn thành SAU khi bật tính năng kho (Chặng 5), KHÔNG trừ ngược cho việc đã hoàn thành trước đó.
- Nhắc sắp hết = ngưỡng tối thiểu + dự báo (tốc độ dùng 90 ngày + việc đã hẹn + máy đến hạn 30 ngày tới), hiện trên Hôm nay. Nút "Tạo danh sách đi mua" (chép gửi Zalo NCC).
- Báo cáo tháng: Nhập–Xuất–Tồn (SL & tiền), top dùng nhiều, hàng tồn >90 ngày, kiểm kho & chênh lệch. Ngày 1 hàng tháng hiện nhắc khi mở app.
### 3.8 AI (Google Gemini)
- Gọi thẳng Gemini API từ trình duyệt bằng khóa MIỄN PHÍ do chủ app nhập trong Cài đặt (IndexedDB, không vào GitHub, không vào sao lưu). Được gửi đầy đủ thông tin khách (tên, mã căn, lịch sử), bill nhà cung cấp và giọng nói để AI viết tin nhắn và xử lý chính xác.
- Không gắn cứng tên mô hình: tải danh sách mô hình theo khóa, mặc định mô hình nhẹ, nút "Đọc lại kỹ hơn" dùng mô hình Pro. Đầu ra JSON theo schema.
- Lỗi vượt hạn mức (429) hoặc offline → hàng chờ "Chờ nhận diện", tự thử lại.
- Dự phòng không cần khóa: "Đọc bill bằng app Gemini" (chép câu lệnh → dùng app Gemini → dán JSON vào ô "Dán kết quả").
- Lớp trung gian AIProvider để sau đổi sang khóa trả phí hoặc Claude. Màn hình "Mức dùng AI tháng này".
- Nhập bill: chụp bill (+ ảnh nhãn hàng) → nén ~300KB → AI trả NCC, ngày, tổng, các dòng (tên trên bill, vật tư khớp, SL, đơn giá) → Xem trước xanh (chắc chắn)/vàng (cần xác nhận)/đỏ (mặt hàng mới) + đối chiếu tổng bill → người dùng xác nhận mới lưu → cộng kho, cập nhật giá nhập, lưu alias.
- Tính năng AI khác: viết tin nhắn theo giọng điệu, dán tin khách trả lời → đề xuất tạo việc/hẹn, nhập việc bằng giọng nói, đọc tem máy/hóa đơn để lấy mốc mua, AI nhận xét báo cáo tháng (chỉ số tổng hợp), chẩn đoán sự cố theo triệu chứng.
### 3.9 Danh mục máy bán
- Bảng MachineProduct: hãng, model, loại (RO/nóng lạnh/ION kiềm/Nano UF/lọc tổng/khác), nhóm theo báo giá, số lõi, giá niêm yết, giá đại lý, giá bán của mình, giá web PA (giá bán + giá niêm yết), link sản phẩm web, ghi chú, ngày cập nhật giá, chu kỳ lõi mặc định. Lưu lịch sử giá đại lý để hiện tăng/giảm khi có báo giá mới.
- Nhập báo giá đại lý: từ CSV/Excel hoặc ảnh/PDF qua AI (dùng chung luồng đọc bill: Xem trước xanh/vàng/đỏ, xác nhận mới lưu). Báo giá đầu tiên ở file bao-gia-dai-ly-2026-01.csv (đã gitignore), ngày báo giá 01/2026, cột: nhom, hang, ten_day_du, model, gia_niem_yet, gia_dai_ly, ghi_chu. Dòng thiếu gia_dai_ly → "Cần kiểm tra". Báo giá quá 3 tháng → nhãn "Báo giá cũ – nên hỏi giá mới".
- Tham khảo web https://phuonganhwater.com/ (nền Sapo): nút "Xem trên Phương Anh" mở link sản phẩm; chưa có link thì mở trang tìm kiếm của web theo model (kiểm tra đúng dạng URL tìm kiếm). Script scripts/crawl-phuonganh.mjs chạy trên máy tính, đọc các trang danh mục máy lọc nước (nghỉ 1–2 giây giữa các lần tải), xuất file phuonganh-gia-web.json (thêm vào .gitignore). App có nút "Nhập giá web" để nạp file này, tự khớp model (chuẩn hóa: viết hoa, bỏ khoảng trắng/gạch), mẫu không khớp → danh sách chọn tay.
- Màn hình "Tư vấn bán máy": lọc loại/hãng/khoảng giá; hiện giá đại lý, giá bán, lãi dự kiến, chênh lệch so với GIÁ WEB THỰC BÁN (không dùng giá niêm yết); nút "Chế độ khách xem" ẩn giá vốn & lãi; "Gửi báo giá" (tin có tên máy, giá, link web) qua Nhắn 2 chạm; so sánh 2–3 máy.
- Chốt bán: tạo việc Lắp đặt chọn mẫu máy → tự điền giá vốn & giá bán; gắn máy vào căn, ngày lắp làm mốc tính hạn lõi; Thống kê tách riêng doanh thu/lãi bán máy.
### 3.11 Lịch hẹn, Nhắc hẹn & Ảnh hiện trạng
- **Giờ hẹn & thời lượng**: `Job` lưu `scheduledTime` (`HH:mm`) và `durationMinutes` (phút). Cài đặt lưu thời lượng mặc định theo loại việc (thay lõi 45p, sửa chữa 60p, lắp đặt 90p, tư vấn 30p, bảo hành 45p — sửa được), giờ làm việc từng ngày T2–CN (mặc định `08:00–20:00`), thời gian di chuyển mặc định 30p (cùng tòa / cùng địa chỉ: 5p). Form tạo/sửa việc Hẹn có nút chọn nhanh Sáng (8h/9h/10h), Chiều (14h/15h/16h), Tối (18h/19h).
- **Báo trùng & gợi ý giờ** (`src/utils/scheduler.ts` — hàm thuần có unit test): kiểm tra chồng lấn có tính thời lượng + di chuyển → hiện khung đỏ `"Trùng lịch với [mã căn] – [tên] – [giờ]"`. Gợi ý 3 giờ trống gần nhất trong giờ làm việc (cùng ngày trước, rồi ngày kế tiếp), ưu tiên **gộp tuyến** ngay trước/sau lịch cùng tòa/khu vực (ghi `"Gộp tuyến với [mã căn]"`). Màn hình **Lịch** xem ngày dạng dòng thời gian (vuốt đổi ngày) & xem tuần dạng danh sách, mở từ Hôm nay.
- **Nhắc hẹn** (`src/utils/calendar.ts`): nút "Thêm vào lịch điện thoại" ngay sau khi lưu việc Hẹn và trong chi tiết việc. Chốt theo kết quả thử thực tế S20 FE + Google Calendar (**S20 FE: K3 ✓, K1 ✗, K2 ✗ chỉ tải file**): mặc định mở ngay bằng **K3** (`https://calendar.google.com/calendar/render?action=TEMPLATE...`), tham số `dates` dùng giờ địa phương `YYYYMMDDTHHmmss/YYYYMMDDTHHmmss` (không chữ `Z`) kèm `ctz=Asia/Ho_Chi_Minh`, đầy đủ `text`, `location`, `details` (mã căn, SĐT, gói, giá) mã hóa URL tiếng Việt; bỏ bước thử K1 và chờ 1,5s. Vẫn giữ K1/K2 trong trang thử **Thử thêm vào lịch (K1–K3)** ở Cài đặt > Nâng cao. Sau khi bấm "Thêm vào lịch" lần đầu hiện hướng dẫn 1 lần: *"Để tự nhắc trước 6 tiếng: trên máy tính vào calendar.google.com > ⚙ Cài đặt > chọn lịch của bạn > Thông báo sự kiện > Thêm 6 giờ"* (nút *"Đã cài, không nhắc lại"*). Trong app: thẻ đỏ **"Sắp đến hẹn"** ở đầu màn Hôm nay khi còn ≤ 6 tiếng (nút Nhắn xác nhận / Bản đồ / Gọi) + tin mẫu mới **"Xác nhận lịch hẹn"** (`{ten}`, `{ngay}`, `{gio}`, `{ma_can}`).
- **Ảnh hiện trạng** (Dexie v4, bảng `jobPhotos`): `jobId`, `machineId`, `apartmentId`, loại (`Trước khi làm` / `Sau khi làm` / `Lõi cũ` / `Tem máy` / `Khác`), nén JPEG cạnh dài ~1280px, quality ~0.7 (~200KB) lưu `Blob` trong IndexedDB. Chuyển việc sang "Đã xong" → mở màn hình **Chụp ảnh hiện trạng** (bỏ qua được, 4 ô theo loại, camera + thư viện nhiều ảnh). Thư viện ảnh trong chi tiết việc & chi tiết căn (xem to, xóa, nút **Gửi ảnh cho khách** qua Web Share `files`). Sao lưu JSON mặc định KHÔNG kèm ảnh + nút **"Sao lưu kèm ảnh"** riêng; Khôi phục đọc được cả hai; Cài đặt hiện dung lượng ảnh đang dùng.
- **Thông tin máy & cập nhật phiên bản PWA** (Dexie v5): `Machine` thêm `machineType` (`RO để gầm`, `RO có tủ`, `Nóng nguội`, `Nóng lạnh`, `ION kiềm`, `Nano UF`, `Khác`) và `coreCount` (số lõi). Form việc (Tạo mới & Cập nhật) và Chi tiết căn dùng chung modal thêm/sửa máy có chip Hãng (`Karofi`, `Kangaroo`, `Sunhouse`, `Mutosi`, `Hòa Phát`, `Livotec`, `Khác`), Loại máy, 27 gợi ý Model (chọn model tự điền Hãng & Loại), số lõi, ngày mua/lắp; máy thiếu thông tin hiện khung vàng **"Máy chưa rõ thông tin"** + nút **"Bổ sung thông tin máy"** (sửa trực tiếp giữ nguyên lịch sử thay lõi) và lựa chọn **"+ Thêm máy mới"**; máy thiếu hãng/loại tính vào nhóm **"Bổ sung dần"**. PWA dùng `registerType: 'prompt'`, hiển thị dòng **`Phiên bản: <chặng> – <commit ngắn> – <ngày giờ build>`** ở đầu tab Thêm và cuối Cài đặt, tự gọi `registration.update()` khi mở/quay lại app (`visibilitychange`), thanh **"Có bản cập nhật mới – Cập nhật ngay"** (`skipWaiting` + tải lại) và nút **"Kiểm tra cập nhật"**, tuyệt đối không xóa IndexedDB.
### 3.12 Đồng bộ 2 máy qua Google Drive
- **Mục tiêu & kiến trúc**: Đồng bộ dữ liệu giữa 2 điện thoại Android (Chrome / PWA cài màn hình chính) bằng **cùng 1 tài khoản Google**, vẫn offline-first (Dexie là nguồn chính, không máy chủ riêng).
- **Đăng nhập Google** (`src/utils/googleAuth.ts`): Google Identity Services Token Client, scope `https://www.googleapis.com/auth/drive.appdata`, Client ID mặc định `1056124721079-cvr28otgk0euq5mq3ago2d7ut8n43878.apps.googleusercontent.com` (sửa được trong Cài đặt). Hỗ trợ PWA standalone: tự dự phòng **Redirect OAuth2** nếu popup bị chặn. Xin lại token im lặng (`prompt: ''`) khi hết hạn, không được thì hiện nút **"Đăng nhập lại"**. Dịch mã lỗi OAuth (`redirect_uri_mismatch`, `access_blocked`/`access_denied`, `popup_closed`...) sang tiếng Việt + hướng dẫn sửa; có trang **"Thử đăng nhập Google"** trong Cài đặt > Nâng cao hiển thị lỗi gốc.
- **Chuyển ID sang UUID** (Dexie v6, `src/utils/uuidMigration.ts`, `src/utils/uuidMigrationRunner.ts`): toàn bộ ID nghiệp vụ (`apartments`, `machines`, `contacts`, `jobs`, `jobPhotos`, `referrers`, `notebook`, `inventory`, `stockMovements`, `mergeCandidates`, vật tư/gói tự tạo) chuyển sang UUID v4 và cập nhật toàn bộ khóa liên kết; giữ ID cố định cho danh mục mặc định (`settings: 'main'`, 32 vật tư/6 gói/6 mẫu tin mặc định) và `${machineId}__${coreGroup}` cho `reminderCycles`. Tự tải file sao lưu JSON trước khi chuyển.
- **Mô hình đồng bộ, chống vòng lặp & tránh nhân đôi** (`src/utils/syncMerge.ts`, `src/utils/driveClient.ts`, `src/utils/syncEngine.ts`):
  + Mọi bản ghi có `updatedAt` (UTC ISO), `deviceId`, `deleted` (tombstone). Hook Dexie `creating`/`updating` tự gắn `updatedAt`/`deviceId` cho mọi đường ghi cục bộ, và **bỏ qua** khi đang áp dụng dữ liệu từ Drive (`runWithRemoteSyncContext`) để **chống vòng lặp đồng bộ** (không đổi `updatedAt`/`deviceId`, không đặt `pendingPush`).
  + Trên Drive `appDataFolder`: mỗi máy CHỈ ghi file riêng `device-<deviceId>.json` (nén gzip nếu nhỏ hơn), đọc file các máy khác và gộp từng bản ghi theo `updatedAt` UTC mới hơn thắng (`deleted: true` cùng quy tắc). Ảnh (`jobPhotos`) lưu riêng `photo-<id>.jpg`, chỉ tải lười khi mở xem; metadata đồng bộ như bản ghi thường.
  + **KHÔNG đồng bộ**: khóa API AI (`apiKey`), cấu hình riêng máy (cách mở Zalo, cách thêm lịch, `deviceId`, `deviceName`, `googleClientId`, gợi ý đã tắt).
  + **Kiểm tra lệch giờ**: đọc header `Date` từ Google Drive API; nếu giờ máy lệch > 2 phút → hiện cảnh báo *"Giờ điện thoại không chính xác – bật Ngày giờ tự động"*.
  + **Chống nhân đôi 2 máy**: lần đầu cả máy và Drive đều có dữ liệu → hiện màn hình xác nhận so sánh số bản ghi và mã căn chuẩn hóa; nếu nghi cả 2 máy tự nhập Excel riêng → cảnh báo đỏ và đề xuất *"Dùng dữ liệu trên Drive, bỏ dữ liệu máy này"* (tự sao lưu trước). Khi đã bật đồng bộ: "Nhập Excel" / "Xóa hết rồi nhập lại" cảnh báo lan sang máy kia và dùng tombstone thay vì xóa thẳng; "Khôi phục từ file sao lưu" hỏi xác nhận 2 bước và đặt `updatedAt` = thời điểm khôi phục.
- **Tự đồng bộ & giao diện**: Đồng bộ khi mở app, quay lại app (`visibilitychange`), 5 giây sau lần lưu gần nhất (gom thay đổi), khi có mạng lại (`online`), và nút **"Đồng bộ ngay"**. Header có biểu tượng trạng thái (đã đồng bộ / đang đồng bộ / chờ mạng / lỗi). Cài đặt > **"Đồng bộ Google Drive"** hiển thị email, tên máy, danh sách máy trên Drive + lần đồng bộ cuối, và nhật ký đồng bộ kèm các ca 2 máy cùng sửa 1 bản ghi.
- **Sao lưu lên Google Drive (thư mục nhìn thấy)** (`src/utils/driveBackupLogic.ts`, `src/utils/driveBackup.ts`, `src/components/RestoreBackupModal.tsx`):
  + Dùng thêm scope `https://www.googleapis.com/auth/drive.file` theo kiểu tăng dần (`include_granted_scopes: true`), chỉ hỏi khi bấm sao lưu/khôi phục Drive lần đầu.
  + Tự tạo thư mục `"May Loc Nuoc - Sao luu"` trong My Drive và đồng bộ `driveBackupFolderId` qua `sharedSettings` giữa 2 máy (đổi tên/di chuyển thư mục trong Drive vẫn lưu đúng theo `folderId`; nếu bị xóa/vào Thùng rác thì báo và hỏi tạo lại).
  + Nút **"Sao lưu ngay"** (Cài đặt & thẻ nhắc trên Hôm nay) upload `sao-luu-YYYY-MM-DD-HHmm.json` (và bản kèm ảnh riêng `-kem-anh.json`), hiện *"Đã lưu lên Drive lúc ..."* + nút **"Mở thư mục trên Drive"**; khi offline/chưa đăng nhập thì tải về máy như cũ + ghi chú *"Chưa lên Drive"*.
  + Tự sao lưu 1 lần/ngày khi online và đã cấp quyền (kiểm tra đã có file cùng ngày từ máy kia thì bỏ qua); tự dọn bản cũ giữ **30 bản gần nhất + bản cuối mỗi tháng** (chỉ xóa file có tiền tố `sao-luu-`).
  + **Khôi phục** có 2 tab: **Từ Google Drive** (liệt kê ngày giờ, máy tạo, dung lượng → xác nhận 2 bước áp dụng quy tắc đồng bộ) và **Từ file trên máy**.
- **Ẩn Nhập Excel để tránh nhân đôi**: Màn Hôm nay khi máy chưa có dữ liệu hiện thẻ lớn **"Đăng nhập Google để tải dữ liệu"** + dòng nhỏ *"Chưa có dữ liệu ở đâu? → Nhập từ Excel"*. Gỡ Nhập Excel khỏi menu chính tab Thêm, chuyển vào **Cài đặt > Nâng cao > Nhập từ Excel (chỉ dùng 1 lần)**; khi đã bật đồng bộ hoặc đã có dữ liệu → cảnh báo đỏ 2 bước *"Nhập Excel lần nữa sẽ tạo bản trùng trên TẤT CẢ các máy"* và bước 2 bắt buộc gõ **`NHAP LAI`**.

## 4. Tiến độ
- [x] Chặng 1: PWA offline, IndexedDB 12 bảng, Persistent Storage, 32 vật tư + 6 gói, Cài đặt, Sao lưu/Khôi phục, khung 5 tab. Đã lên GitHub Pages.
- [x] Chặng 2: Nhập Excel thông minh (Xem trước, chống nhập trùng, tồn đầu kỳ từ Trang tính 3, Sổ tay từ Trang tính 2, script kiểm thử khớp 100% chỉ in số tổng hợp). Đã lên GitHub Pages.
- [x] Chặng 3: Hôm nay (quá hạn/7/30 ngày, nhắc 2 lần, Cần liên hệ chủ nhà, lịch thi công, đợi phản hồi) + Tạo/sửa việc nhanh (chọn vật tư) + Zalo/Gọi/Bản đồ/Chép tin + Nhắn 2 chạm + Nhắc hàng loạt. Đã lên GitHub Pages.
- [x] Chặng 4A: Tab Căn hộ (danh sách tìm chuẩn hóa/lọc, trang chi tiết tách Chủ nhà & Người đang thuê, đổi người thuê lưu lịch sử + nhắc liên hệ, nhiều máy, mốc lõi theo nguồn + nhập tháng/năm hoặc năm + câu gợi ý hỏi khách, lịch sử việc bấm sửa, người giới thiệu, thêm/sửa/xóa xác nhận 2 lần) + Cần kiểm tra trong tab Thêm (huy hiệu số Cần sửa ngay, 9 mục gập sửa trực tiếp / bỏ qua, gộp căn trùng so sánh 2 căn cạnh nhau tự sao lưu JSON, Bổ sung dần chỉ hiện tổng & hỏi đúng lúc). Đã lên GitHub Pages.
- [x] Chặng 4B (Phần 1): Người giới thiệu & Hoa hồng (`ReferrersView.tsx`, `referrerActions.ts` — danh bạ, mức hoa hồng riêng/mặc định, tổng khách/doanh thu/hoa hồng/đã trả/còn nợ, đánh dấu Đã trả/Chưa trả + ngày trả, Trả hết 1 chạm có xác nhận, Gọi/Mở Zalo chuẩn S20 FE, khớp 0đ hoa hồng Uyên) + Thống kê tháng & cả năm (`StatsView.tsx`, `statsEngine.ts` — chỉ tính việc Đã xong gom theo Ngày thi công/Ngày liên hệ, vuốt đổi tháng + xem cả năm, Doanh thu/Vốn/Hoa hồng/Lợi nhuận/Số việc/Khách mới-quay lại, phân tích Chủ nhà/Khách thuê/Chưa rõ & Nguồn khách, biểu đồ 12 tháng, bấm vào mọi con số xem danh sách việc chi tiết). Đã lên GitHub Pages.
- [ ] Chặng 4B (Phần 2): Quản lý Tin nhắn mẫu, Sổ tay, Xuất Excel sao lưu (và bổ sung file `.xlsx` vào Sao lưu Drive).
- [x] Chặng 4D: Lịch hẹn, Nhắc hẹn & Ảnh hiện trạng (Dexie v4 bảng `jobPhotos`, giờ hẹn & thời lượng, báo trùng + gợi ý 3 giờ trống ưu tiên gộp tuyến, màn hình Lịch ngày timeline vuốt đổi ngày & tuần danh sách, Thêm vào lịch chốt mặc định K3 giờ địa phương `ctz=Asia/Ho_Chi_Minh` + trang thử K1–K3 + hướng dẫn nhắc 6h sau lần bấm đầu, thẻ đỏ Sắp đến hẹn ≤ 6h + mẫu Xác nhận lịch hẹn, chụp/nén ~200KB/thư viện/gửi ảnh Zalo, sao lưu JSON riêng kèm ảnh). Đã lên GitHub Pages.
- [x] Chặng 4E: Đồng bộ 2 máy qua Google Drive `appDataFolder` + Sao lưu/Khôi phục thư mục Drive nhìn thấy `"May Loc Nuoc - Sao luu"` (quyền tăng dần `drive.file`, đồng bộ `folderId`, tự sao lưu 1 lần/ngày, giữ 30 bản gần nhất + bản cuối mỗi tháng, Khôi phục 2 tab Drive/Máy, thẻ nhắc Hôm nay) + Ẩn Nhập Excel vào Nâng cao kèm cảnh báo đỏ 2 bước gõ `NHAP LAI`. Đã lên GitHub Pages.
- [ ] Chặng 5: Kho (nhập tay, thành phần gói, tự trừ/hoàn kho, giá bình quân, nhắc sắp hết, báo cáo tháng, kiểm kho).
- [ ] Chặng 5b: Danh mục máy bán (mục 3.9).
- [ ] Chặng 6: AI Gemini (Cài đặt khóa, nhập bill bằng ảnh, giọng nói, viết tin, đọc tin khách, đọc tem máy, nhận xét báo cáo).
- [ ] Chặng 7: Kiểm tra tổng thể & tối ưu trên Samsung S20 FE / iPhone.
