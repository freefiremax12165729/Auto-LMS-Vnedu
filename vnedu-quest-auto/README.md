# vnEdu Quest Auto

Extension Chrome (Manifest V3) tự động hoàn thành nhiệm vụ và khóa học trên LMS vnEdu, hỗ trợ 4 chế độ:

- **Hoàn thành 100%**: quét nhiệm vụ và khóa học đang mở có tiến độ dưới 100% rồi tự hoàn thành. Bỏ qua nội dung đã hết hạn hoặc chỉ xem lại.
- **Đẩy 10^15%**: đẩy tiến độ các học liệu còn hạn lên mốc `1000000000000000%` (10^15), giữ thanh tiến độ và nhãn % gọn trong thẻ khóa học.
- **Khôi phục 100%**: tìm các module đang bị lệch >100% (ví dụ `1.0E+15`) trong khóa đang diễn ra và đưa về mức hiển thị 100.00%.
- **Hạ tiến độ**: hạ các khóa đang diễn ra có tiến độ 100% xuống mức chọn (0.1% hoặc 1%). Mức 0.1% được server lưu là `0.1001` và hiển thị lại thành 0.1%. Khóa hết hạn, chưa mở hoặc học liệu chỉ xem lại (`view_only`) bị bỏ qua; module có tiến độ >100% không hạ được qua API lưu hiện tại sẽ được báo rõ. Có thể lọc theo tên khóa.

## Cài đặt

1. Mở `chrome://extensions` (hoặc `brave://extensions`).
2. Bật **Developer mode**.
3. Bấm **Load unpacked** và chọn thư mục chứa extension.
4. Mở LMS vnEdu và đăng nhập.
5. Bấm icon extension trên thanh công cụ.

## Sử dụng

- Chọn chế độ, chỉnh tốc độ video / số lượt quét (chế độ hoàn thành & 10^15%) hoặc mức hạ / lọc tên khóa (chế độ hạ tiến độ).
- Bật/tắt tự tải lại trang sau khi xong.
- Nút **Dừng** dừng ngay; log hiển thị tiến trình và lỗi; nút **Tải log lỗi** xuất file `.txt`.
- Sau khi chạy xong, trang tự tải lại (nếu bật) để cập nhật tiến độ.

## Ghi chú

- Cần đăng nhập LMS trước khi chạy.
- Nhiệm vụ dạng bài kiểm tra, khảo sát, phòng học ảo cần làm thủ công.
- Cập nhật code: vào trang quản lý extension và bấm **Reload**.

## Cấu trúc

- `manifest.json` — khai báo extension
- `background.js` — service worker
- `content/main.js` — xử lý chính
- `content/bridge.js` — cầu nối message
- `page-fix.css` — giữ thanh tiến độ / nhãn % lớn không tràn thẻ khóa học
- `popup.html`, `popup.css`, `popup.js` — giao diện popup
- `icons/` — icon 16/32/48/128
