# Webhook, API Envelope & Telegram Bot UX Specification

Tài liệu đặc tả kỹ thuật chi tiết cho toàn bộ REST Endpoints, chuẩn Envelope JSON, cấu trúc khóa Redis và trải nghiệm tương tác (UX) của Telegram Bot trong `project-2-omnichannel-hub`.

---

## 1. Chuẩn Envelope Pattern & Validation

Mọi phản hồi từ `omnichannel-hub` tuân thủ cấu trúc chuẩn (được đảm bảo bởi `ApiResponse` và `AllExceptionsFilter`):

- **Success Envelope:**
  ```json
  {
    "success": true,
    "code": "ENROLLMENT_QUEUED",
    "message": "Đơn đăng ký khóa học đã được đưa vào hàng đợi xử lý.",
    "data": {
      "idempotency_key": "ENR-TEST-001",
      "job_id": "ENR-TEST-001",
      "status": "QUEUED"
    },
    "timestamp": "2026-12-12T07:30:00.000Z"
  }
  ```
- **Error Envelope:**
  ```json
  {
    "success": false,
    "code": "ERR_PAYMENT_IN_PROGRESS",
    "message": "Giao dịch với idempotency_key 'PAY-CONCURRENT-01' đang được xử lý.",
    "errors": [
      {
        "field": "idempotency_key",
        "detail": "Concurrent duplicate request while payment lock is active"
      }
    ],
    "timestamp": "2026-12-12T07:35:12.000Z"
  }
  ```
- **Global `ValidationPipe` (`src/main.ts`):** `whitelist: true`, `transform: true`, `enableImplicitConversion: true`. Khi dữ liệu sai định dạng, `AllExceptionsFilter` trả `HTTP 400` với `code = "ERR_VALIDATION_FAILED"` và danh sách `{ field, detail }`.

---

## 2. Danh mục REST Endpoints

| Method | Path | HTTP Status | Auth | Mô tả |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | `200` | Public | Kiểm tra service & Redis (`PING`). Trả `HEALTHY` (`UP`/`CONNECTED`) hoặc `DEGRADED` (`DEGRADED`/`DISCONNECTED`). |
| `POST` | `/api/v1/hub/enrollments` | `202` | Public | Validate `CreateEnrollmentDto`, kiểm tra cache `enrollment:status:{key}`, đẩy job vào BullMQ `enrollment_queue`. |
| `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | `200` / `404` | Public | Lấy trạng thái xử lý từ Redis (`QUEUED`, `CONFIRMED`, `PENDING_APPROVAL`, `FAILED`). |
| `POST` | `/api/v1/hub/webhooks/payment` | `200` / `400` / `409` | Public | Webhook thanh toán tổng quát (bắt buộc trường `gateway`). |
| `POST` | `/api/v1/hub/webhooks/vietqr` | `200` / `409` | Public | Webhook VietQR (mặc định `gateway = dto.gateway \|\| "VIETQR"`). |
| `POST` | `/api/v1/hub/webhooks/momo` | `200` / `409` | Public | Webhook MoMo (mặc định `gateway = dto.gateway \|\| "MOMO"`). |
| `POST` | `/api/v1/hub/notifications/asset-maintenance` | `200` / `401` | `X-Internal-Api-Key` | Nhận cảnh báo bảo trì thiết bị AMS hoặc cảnh báo sai lệch AP (nếu có `maintenance_type = AP_RECONCILIATION_DISCREPANCY` hoặc `reconciliation_id`/`po_number`/`discrepancies`). |
| `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `200` / `401` | `X-Internal-Api-Key` | Endpoint chuyên biệt cho Project 3B (Java AP Engine) gửi cảnh báo sai lệch đối soát 3 chiều (`ApDiscrepancyAlertDto`). |
| `POST` | `/api/v1/hub/telegram/simulate-approval` | `200` | Test/Mock | Giả lập Quản lý bấm nút `[Phê duyệt]` / `[Từ chối]` (`decision`: `APPROVED` \| `REJECTED`). |
| `POST` | `/api/v1/hub/telegram/simulate-checkin` | `200` | Test/Mock | Giả lập Giảng viên gõ `/checkin` trên Telegram. |

---

## 3. Đặc tả Luồng Lũy đẳng & Khóa Redis

### 3.1. Bảng Schema Khóa Redis

| Redis Key Pattern | Thành phần ghi | Giá trị lưu | TTL | Mục đích |
| :--- | :--- | :--- | :--- | :--- |
| `enrollment:status:{idempotency_key}` | `EnrollmentController`, `EnrollmentProcessor` | JSON `CachedEnrollmentStatus` (`QUEUED`, `CONFIRMED`, `PENDING_APPROVAL`, `FAILED`) | `86400s` (24h) | Chống trùng job khi Landing Page retry và phục vụ polling `GET /enrollments/:key`. |
| `idempotency:payment:{idempotency_key}` | `WebhookService` | `"LOCKED"` (khi đang gọi Odoo) -> JSON `ApiEnvelope` (sau khi thành công) | `60s` (lock) / `86400s` (result) | Khóa nguyên tử `SET NX EX 60` đảm bảo chỉ 1 request gọi Odoo; replay cache `24h` nếu webhook lặp lại; `DEL` nếu Odoo lỗi để cho phép retry. |
| `tg:approval:{approval_request_id}` | `TelegramBotService` | JSON `StoredApprovalContext` (`approval_request_id`, `approval_type`, `reference_code`) | `604800s` (7 ngày) | Khôi phục ngữ cảnh chứng từ khi Quản lý bấm inline button nhiều ngày sau khi nhận thông báo. |

### 3.2. Trạng thái Xử lý Payment Webhook (`WebhookService`)

```mermaid
stateDiagram-v2
    [*] --> CheckLock: "SET idempotency:payment:{key} LOCKED NX EX 60"
    CheckLock --> Acquired: "OK (First request)"
    CheckLock --> ExistingKey: "Nil (Key exists)"

    Acquired --> CallOdoo: "POST /api/v1/erp/oms/payments/webhook"
    CallOdoo --> CachedSuccess: "HTTP 200 -> SET JSON EX 86400"
    CallOdoo --> LockReleased: "Upstream Error -> DEL key"
    CachedSuccess --> [*]: "Return HTTP 200 Envelope"
    LockReleased --> [*]: "Propagate Error (Retryable)"

    ExistingKey --> InProgress: "Value == LOCKED or null"
    ExistingKey --> ReplayCache: "Value == Cached JSON"
    InProgress --> [*]: "HTTP 409 ERR_PAYMENT_IN_PROGRESS"
    ReplayCache --> [*]: "HTTP 200 Cached Envelope (No Odoo Call)"
```

---

## 4. Đặc tả Telegram Bot UX & Notification Templates

### 4.1. Chế độ Vận hành (`MOCK_MODE` vs `LIVE`)

- **`MOCK_MODE`:** Kích hoạt tự động khi `TELEGRAM_BOT_TOKEN` rỗng hoặc bằng `dummy_token` (không phân biệt hoa/thường), hoặc fallback khi chưa cấu hình `targetChatId` / chưa khởi tạo bot.
  - Không gọi `api.telegram.org`, không launch Telegraf polling.
  - Trả `mode: "MOCK"` và `telegram_message_id` tăng tuần tự bắt đầu từ `99401`.
  - Ghi log rõ người nhận, nội dung định dạng HTML và danh sách callback buttons.
- **`LIVE`:** Khi có `TELEGRAM_BOT_TOKEN` hợp lệ.
  - Khởi động `bot.launch()` bất đồng bộ (nếu lỗi kết nối sẽ log error và fallback an toàn, không crash server).
  - Bật `parse_mode: 'HTML'` và inline keyboard cho thông báo phê duyệt.

### 4.2. Template #1 — Phê duyệt Hạn mức Nợ Học phí (`BR-01`)

- **Đích nhận:** `TELEGRAM_MANAGER_CHAT_ID`
- **Nội dung hiển thị (HTML):**
  ```text
  🔔 YÊU CẦU PHÊ DUYỆT HẠN MỨC NỢ HỌC PHÍ (BR-01)
  • Mã yêu cầu: {approval_request_id}
  • Chứng từ: {reference_code}
  • Mã học viên: {student_code}
  • Học viên: {student_name}
  • Công nợ đề xuất: {requested_debt} VNĐ
  • Hạn mức mặc định: {credit_limit} VNĐ (mặc định 5,000,000 VNĐ)
  Vui lòng chọn hành động bên dưới:
  ```
- **Inline Keyboard Actions:**
  - Nút 1: `✅ Phê duyệt` -> Callback Data: `APR:APPROVED:{approval_request_id}`
  - Nút 2: `❌ Từ chối` -> Callback Data: `APR:REJECTED:{approval_request_id}`
- **Phản hồi UX sau khi bấm nút:**
  - Toast callback (`answerCbQuery`): `Đã xử lý: {APPROVED|REJECTED}`
  - Reply message: `✅ Kết quả phê duyệt [{approval_request_id}]: {decision} -> Trạng thái chứng từ: {new_document_status}`
  - Nếu lỗi Odoo: Toast `Lỗi đồng bộ Odoo!` + Reply `❌ Không thể cập nhật quyết định tới Odoo: {error_message}`

### 4.3. Template #2 — Lệnh Giảng viên Check-in (`/checkin`)

- **Cú pháp lệnh:** `/checkin <instructor_code> <classroom_code> <session_code>`
- **Ví dụ hợp lệ:** `/checkin EMP-GV-012 CLS-HN01-T7CN SES-20261212-01`
- **Validation UX (khi thiếu tham số `< 4` tokens):**
  ```text
  Cú pháp đúng: /checkin <instructor_code> <classroom_code> <session_code>
  Ví dụ: /checkin EMP-GV-012 CLS-HN01-T7CN SES-20261212-01
  ```
- **Phản hồi thành công:**
  ```text
  ✅ Check-in thành công!
  Giảng viên: {instructor_name}
  Buổi học: {session_code}
  Thiết bị sẵn sàng: {assigned_assets joined by ', ' | 'Không có'}
  ```

### 4.4. Template #3 — Cảnh báo Bảo trì Thiết bị (AMS)

- **Endpoint:** `POST /api/v1/hub/notifications/asset-maintenance` (Header `X-Internal-Api-Key`)
- **Đích nhận:** `TELEGRAM_TECH_CHAT_ID` (fallback `TELEGRAM_MANAGER_CHAT_ID`)
- **Nội dung hiển thị (HTML):**
  ```text
  🛠️ CẢNH BÁO BẢO TRÌ THIẾT BỊ (AMS)
  • Mã cảnh báo: {alert_id}
  • Thiết bị: {asset_name} ({asset_code})
  • Cơ sở: {branch_name}
  • Loại bảo trì: {maintenance_type | PREVENTIVE_CYCLE}
  • Hạn bảo trì: {due_date}
  • Số giờ sử dụng: {usage_hours} giờ
  ```

### 4.5. Template #4 — Cảnh báo Sai lệch Đối soát 3 Chiều AP (`BR-04`, Regression `BUG-001`)

- **Endpoint:** `POST /api/v1/hub/notifications/ap-discrepancy` hoặc `/asset-maintenance` với `maintenance_type = "AP_RECONCILIATION_DISCREPANCY"`
- **Đích nhận:** `TELEGRAM_MANAGER_CHAT_ID` (fallback `TELEGRAM_TECH_CHAT_ID`)
- **Lưu ý DTO Whitelist (`BUG-001`):** `AssetMaintenanceAlertDto` và `ApDiscrepancyAlertDto` khai báo đầy đủ cả `summary` lẫn `message` (cùng `reconciliation_id`, `po_number`, `supplier_invoice_number`, `vendor_name`, `severity`, `discrepancies`) để `ValidationPipe({ whitelist: true })` không làm rơi trường `message` do Java AP Engine gửi sang.
- **Nội dung hiển thị (HTML):**
  ```text
  🚨 CẢNH BÁO SAI LỆCH ĐỐI SOÁT 3 CHIỀU (AP - BR-04)
  • Mã cảnh báo: {alert_id}
  • Mã đối soát: {reconciliation_id}
  • Đơn mua hàng (PO): {po_number}
  • Số Hóa đơn NCC: {supplier_invoice_number}
  • Nhà cung cấp: {vendor_name}
  • Chi tiết: {summary || message}
  • Số dòng sai lệch: {discrepancies.length}
  • Dữ liệu: {JSON.stringify(discrepancies)}
  ```
