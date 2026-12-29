# vnEdu Quest Auto

Chrome extension (Manifest V3) tự động hoàn thành nhiệm vụ (quest) trên LMS vnEdu (`*.lms.vnedu.vn`).

## Cài đặt

1. Mở `chrome://extensions`.
2. Bật **Developer mode**.
3. Bấm **Load unpacked** → chọn thư mục `C:\Users\freef\Downloads\vnedu-quest-auto`.
4. Mở trang LMS đã đăng nhập, ví dụ `https://nguyengiathieu.lms.vnedu.vn/app/goc-hoc-tap/lop-hoc/nhiem-vu`.
5. Bấm biểu tượng extension → **Bắt đầu**.

Tab LMS sẽ được đưa lên foreground khi chạy để timer không bị Chrome throttle.

## Cách hoạt động

- Content script chạy trong `MAIN` world của trang LMS, đọc JWT từ `localStorage.getItem("authen")` → `jwtToken`.
- Gọi trực tiếp API cùng origin với header `Authorization: <jwtToken>` (multipart/form-data, giống helper `it` của SPA gốc).
- Lấy danh sách nhiệm vụ: `POST /service/user/getNeededCompleteMission`.
- Lọc trước khi chạy: bỏ qua nhiệm vụ đã xong, đã hết hạn (`end_date` < hiện tại), chưa đến thời gian mở (`start_date` > hiện tại), và nhiệm vụ server báo `isXemLaiHocLieu = true` (chỉ xem lại, không ghi nhận tiến trình).
- Với từng nhiệm vụ chưa xong: `POST /service/study/getNhiemVuStudyInformation` → lấy `courseModule` (module_id, course_id, id, instance) → gọi study + saveUserInteractive theo từng loại module.
- Quét thêm danh sách khóa học đã tham gia: `POST /service/course/getListCourseStudent` (limit 200, mọi tab/trạng thái) → lọc khóa có `completion_percent < 100`, bỏ qua khóa đã hết hạn (`end_date` < hiện tại) hoặc chưa mở (`start_date` > hiện tại).
- Với từng khóa còn hạn mà chưa 100%: `POST /service/course/enjoin` (giống bấm "Vào học" ở `/app/khoa-hoc/<id>`) → lấy `courseHoclieus` và `completions`; bỏ qua khóa `isXemLai = true`; với từng học liệu có tiến độ < 100% và `allowStudy !== false` → chạy `study + saveUserInteractive` theo `module_id` của học liệu (gửi `id` = instance, `course_module_id` = cMId).
- Token hết hạn (`type: "require_login"`) → tự gọi `GET /service/security/refreshToken` rồi retry.

## Module hỗ trợ

| module_id | Loại | Endpoint chính |
|---|---|---|
| 3 | presentation | `/module/lms/service/lessonPresentation/study` + `lessonPresentationInteractive/saveUserInteractive` (PPT/DOC/PDF tăng dần `process` nếu server tính theo trang) |
| 5 | SCORM | `lessonScorm/study` + `lessonScormInteractive/saveUserInteractive` (payload phẳng `dataUserInterActive` + `suspend_data_full` = cmi JSON, giống player wrapper post lên; hỗ trợ cả SCORM 1.2 và 2004) |
| 6 | video | `lessonVideo/study` + `lessonVideoInteractive/saveUserInteractive`; câu hỏi kèm video tự trả lời qua `questionManagement/service/question/getQuestionById` + `submitQuestionVideo` |
| 7 | free | `lessonFree/study` + `lessonFreeInteractive/saveUserInteractive` |
| 8 | homework | `homework/studyV2` + `courseModulesCompletion/save` |
| 12 | video embed | `lessonVideoEmbed/study` + `lessonVideoEmbedInteractive/saveUserInteractive`; loại `type_video === 1` đọc duration thật qua YouTube IFrame API (iframe ẩn) rồi gửi `durationVideo` + `time_suspend` |
| 19 | xAPI | `lessonXApi/study` + `lessonXApiInteractive/saveUserInteractive` (payload phẳng + `suspend_data_full` JSON `{type:"xapi", result:{completed:true,success:true,...}}`) |
| 21 | igiao duc | `lessonIGiaoDuc/study` + `lessonIGiaoDucInteractive/saveUserInteractive` |
| 23 | audio | `lessonAudio/study` + `lessonAudioInteractive/saveUserInteractive` |
| 24 | LTI | `lti/getStudyData` + `lti/saveUserInteractive` |

## Bỏ qua (cần làm thủ công)

- **Module 4 / 22 — quiz**: luồng thi dùng websocket đẩy đề đã mã hóa AES-GCM + key qua `envelope.key`, có captcha/ekyc/webcam/fullscreen, không có đáp án trong REST API. Extension ghi cảnh báo và bỏ qua.
- **Module 9 — khảo sát**: bỏ qua.
- **Module 13–17 — phòng học ảo**: bỏ qua.

## Video (module 6)

- Đọc thời lượng thật bằng `<video preload="metadata">` từ `file_url`.
- Thử lưu mốc cuối (`time_suspend = duration`, `resultPercent = 100`) trước.
- Nếu server trả `data.is_abnormal === 1` (chặn tua) → tự lùi về `last_time_action` và phát tuần tự theo thời gian thực (tốc độ chỉnh trong popup: 1x / 2x / 5x / 10x).
- Nếu video có câu hỏi chèn (`lessonVideo.question`) → tự chọn đáp án `u === 1` và nộp.

- Tự động tải lại trang sau khi chạy xong (mặc định bật, có thể tắt trong popup) để danh sách khóa/nhiệm vụ cập nhật tiến độ mới.

## Báo lỗi khi hạ tiến độ
- Khóa `view_only` (chỉ xem lại/hết hạn): báo rõ thay vì "server chưa ghi nhận".
- Học liệu/module đã bị xóa khỏi khóa mà completion cũ còn sót: báo "module không còn tồn tại".

## Hạ tiến độ (đảo ngược)

- Chọn mode **Hạ tiến độ** trong popup → nhập mức hạ (`0.1%` hoặc `0.001%` để hiển thị 0%) → có thể lọc tên khóa (vd `KHTN`), để trống sẽ áp dụng cho các khóa **đang diễn ra** (`start_date` ≤ hiện tại ≤ `end_date`) đang ở 100%; tự bỏ qua khóa đã hết hạn hoặc chưa mở.
- Với mỗi khóa mục tiêu: gọi `/service/course/enjoin` để lấy `completions`, rồi gọi `/module/lms/service/courseModulesCompletion/save` cho từng `course_module_id` với `result_percent` = mức hạ.
- Server kẹp giá trị `0` thành `0.1%`; gửi số dương nhỏ như `0.001` thì danh sách hiển thị `0`.
- Lưu ý: `completion_state` vẫn là `1` và tiến độ gốc của học liệu không đổi; chỉ `result_percent` / `completion_percent` của khóa bị hạ. Có thể khôi phục bằng mode **Hoàn thành 100%** hoặc gọi lại `courseModulesCompletion/save` với `result_percent: 100`.

## Học liệu chỉ xem lại

Nếu server trả `data.view_only = 1` (nhiệm vụ đã hết hạn / đang ở chế độ xem lại), extension ghi cảnh báo và bỏ qua nhiệm vụ đó thay vì thử lại vô ích.

## Cấu trúc

```
manifest.json
background.js        service worker: gom log/trạng thái theo tab, badge
content/main.js      MAIN world: auth, API, xử lý nhiệm vụ
content/bridge.js    ISOLATED world: cầu nối chrome.runtime <-> window.postMessage
popup.html/.css/.js  UI: bắt đầu/dừng, tốc độ video, số lượt quét, log
```
