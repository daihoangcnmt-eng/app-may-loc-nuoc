# App Quản Lý Dịch Vụ Máy Lọc Nước (PWA Offline)

Ứng dụng PWA chạy offline 100% trên điện thoại (tối ưu Samsung S20 FE / Android / iPhone) cho dịch vụ thay lõi, sửa chữa, lắp đặt và tư vấn bán máy lọc nước tại nhà.

- **Link chạy thật**: https://daihoangcnmt-eng.github.io/app-may-loc-nuoc/
- **Tài liệu nghiệp vụ & tiến độ**: xem [PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md)

## Chạy cục bộ (trên máy tính)

```bash
npm install
npm run dev
```

## Lấy danh mục & giá tham khảo từ web Phương Anh (`phuonganhwater.com`)

App **không tự crawl** khi chạy. Khi cần cập nhật danh mục máy và giá web tham khảo, chạy 1 lệnh trên máy tính:

```bash
npm run crawl:phuonganh
```

Hoặc chạy trực tiếp với tùy chọn:

```bash
node --experimental-strip-types scripts/crawl-phuonganh.mjs --max-pages=15 --out=phuonganh-gia-web.json
```

**Ghi chú:**
- Script tự nghỉ **1,2–2 giây** giữa mỗi trang tải, giới hạn tối đa `--max-pages` trang (mặc định `15`), bỏ qua và ghi log nếu trang nào lỗi (không dừng cả quá trình).
- Thêm cờ `--details` nếu muốn vào thêm trang chi tiết từng máy để lấy bảng thông số kỹ thuật.
- File xuất ra `phuonganh-gia-web.json` đã nằm trong `.gitignore` (không đẩy lên GitHub).
- Mở app → tab **Thêm → Máy bán → Nhập giá web / Báo giá** → chọn file `phuonganh-gia-web.json` để xem trước máy **Mới / Đổi giá / Ngừng bán** và chọn áp dụng (không bao giờ ghi đè giá bán và ghi chú bạn đã tự sửa tay).
