# vnEdu Quest Auto

Extension Chrome (Manifest V3) tự động hoàn thành nhiệm vụ và khóa học trên LMS vnEdu, hoặc hạ tiến độ khóa đang diễn ra.

## Cài đặt

1. Mở `chrome://extensions` (hoặc `brave://extensions`).
2. Bật **Developer mode**.
3. Bấm **Load unpacked** và chọn thư mục chứa extension.
4. Mở LMS vnEdu và đăng nhập.
5. Bấm icon extension trên thanh công cụ.

## Sử dụng

- **Hoàn thành 100%**: quét nhiệm vụ và khóa học đang mở có tiến độ dưới 100% rồi tự hoàn thành. Bỏ qua nội dung đã hết hạn hoặc chỉ xem lại.
- **Hạ tiến độ**: hạ các khóa đang diễn ra có tiến độ 100% xuống mức chọn (0.1% hoặc 0.001%). Khóa hết hạn hoặc chưa mở bị bỏ qua. Có thể lọc theo tên khóa.
- Chỉnh tốc độ video, số lượt quét, bật/tắt tự tải lại trang sau khi xong.
- Nút **Dừng** dừng ngay; log hiển thị tiến trình và lỗi.

## Ghi chú

- Cần đăng nhập LMS trước khi chạy.
- Nhiệm vụ dạng bài kiểm tra, khảo sát, phòng học ảo cần làm thủ công.
- Sau khi chạy xong, trang tự tải lại (nếu bật) để cập nhật tiến độ.
- Cập nhật code: vào trang quản lý extension và bấm **Reload**.

## Cấu trúc

- `manifest.json` — khai báo extension
- `background.js` — service worker
- `content/main.js` — xử lý chính
- `content/bridge.js` — cầu nối message
- `popup.html`, `popup.css`, `popup.js` — giao diện popup
- `icons/` — icon 16/32/48/128
