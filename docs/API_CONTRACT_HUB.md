# API Contract — `omnichannel-hub` (Standalone Reference)

- **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`)
- **Base URL (Local / Docker):** `http://localhost:3000`
- **Data Format:** `application/json`, toàn bộ JSON keys dùng **`snake_case`**, phản hồi tuân thủ **Envelope Pattern**
- **Validation:** Global `ValidationPipe({ whitelist: true, transform: true, enableImplicitConversion: true })` (`src/main.ts`)
- **Exception Normalization:** `AllExceptionsFilter` (`src/common/filters/http-exception.filter.ts`)
- **Liên kết tham chiếu:** [ERROR_CODE_CATALOG.csv](./ERROR_CODE_CATALOG.csv) · [WEBHOOK_AND_BOT_UX_SPEC.md](./WEBHOOK_AND_BOT_UX_SPEC.md) · [USER_STORIES_AND_AC.md](./USER_STORIES_AND_AC.md)

---

## 1. Chuẩn Envelope & Authentication

### 1.1. Success & Error Envelope

```json
{
  "success": true,
  "code": "ENROLLMENT_QUEUED",
  "message": "Đơn đăng ký khóa học đã được đưa vào hàng đợi xử lý.",
  "data": {},
  "timestamp": "2026-12-12T07:30:00.000Z"
}
```

```json
{
  "success": false,
  "code": "ERR_UNAUTHORIZED",
  "message": "Header X-Internal-Api-Key không hợp lệ hoặc bị thiếu.",
  "errors": [
    {
      "detail": "Header X-Internal-Api-Key không hợp lệ hoặc bị thiếu."
    }
  ],
  "timestamp": "2026-12-12T07:35:12.000Z"
}
```

### 1.2. Cơ chế Xác thực (`InternalApiKeyGuard`)

- **Header:** `X-Internal-Api-Key: <INTERNAL_SERVICE_SECRET>`
- **Secrets hợp lệ trên server:** `INTERNAL_SERVICE_SECRET` hoặc `ODOO_API_KEY` (đọc qua `ConfigService`, `trim()` trước khi so sánh).
- **Thuật toán:** So sánh độ dài và `crypto.timingSafeEqual` trên `Buffer` UTF-8 để chống timing attack (`src/common/guards/internal-api-key.guard.ts`).
- **Mã lỗi:**
  - `401 ERR_SERVICE_SECRET_NOT_CONFIGURED`: cả hai biến môi trường đều trống.
  - `401 ERR_UNAUTHORIZED`: thiếu header hoặc không khớp bất kỳ secret nào.

---

## 2. Danh sách 10 REST Endpoints

| # | Method | Path | Success HTTP | Auth | Controller |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/health` | `200` | Public | `HealthController` |
| 2 | `POST` | `/api/v1/hub/enrollments` | `202` | Public | `EnrollmentController` |
| 3 | `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | `200` | Public | `EnrollmentController` |
| 4 | `POST` | `/api/v1/hub/webhooks/payment` | `200` | Public | `WebhookController` |
| 5 | `POST` | `/api/v1/hub/webhooks/vietqr` | `200` | Public | `WebhookController` |
| 6 | `POST` | `/api/v1/hub/webhooks/momo` | `200` | Public | `WebhookController` |
| 7 | `POST` | `/api/v1/hub/notifications/asset-maintenance` | `200` | `X-Internal-Api-Key` | `NotificationController` |
| 8 | `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `200` | `X-Internal-Api-Key` | `NotificationController` |
| 9 | `POST` | `/api/v1/hub/telegram/simulate-approval` | `200` | Public (Test/Mock) | `NotificationController` |
| 10 | `POST` | `/api/v1/hub/telegram/simulate-checkin` | `200` | Public (Test/Mock) | `NotificationController` |

---

## 3. Chi tiết Hợp đồng từng Endpoint

### 3.1. `GET /health`

Kiểm tra trạng thái dịch vụ và kết nối Redis (`PING`).

- **Auth:** Public
- **Response (`200 OK` — `HEALTHY` hoặc `DEGRADED`):**

```json
{
  "success": true,
  "code": "HEALTHY",
  "message": "Omnichannel Hub đang hoạt động bình thường.",
  "data": {
    "service": "omnichannel-hub",
    "status": "UP",
    "redis": "CONNECTED"
  },
  "timestamp": "2026-12-12T07:25:00.000Z"
}
```

---

### 3.2. `POST /api/v1/hub/enrollments`

Tiếp nhận yêu cầu đăng ký khóa học từ Landing Page, kiểm tra deduplication qua Redis `enrollment:status:{idempotency_key}` và đẩy job vào BullMQ `enrollment_queue` (`jobId = idempotency_key`, `attempts = 3`, exponential backoff `2000ms`, `removeOnComplete = 1000`, `removeOnFail = 1000`).

- **Auth:** Public
- **DTO:** `CreateEnrollmentDto` (`src/enrollment/dto/create-enrollment.dto.ts`)
- **Request Body:**

```json
{
  "idempotency_key": "ENR-TEST-001",
  "source_channel": "LANDING_PAGE_STEAM",
  "student": {
    "full_name": "Nguyễn Minh Khôi",
    "phone": "0912345678",
    "email": "khoi.nm@example.com",
    "parent_name": "Nguyễn Văn Hùng",
    "parent_phone": "0987654321"
  },
  "course_code": "STEAM-ROBOTICS-101",
  "classroom_code": "CLS-HN01-T7CN",
  "tuition_fee": 8500000,
  "paid_amount": 3000000,
  "payment_method": "VIETQR"
}
```

- **Response (`202 Accepted` — `ENROLLMENT_QUEUED`):**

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

- **Errors:** `400 ERR_VALIDATION_FAILED` (email không hợp lệ, `tuition_fee < 0`, `paid_amount < 0`, thiếu trường bắt buộc).

---

### 3.3. `GET /api/v1/hub/enrollments/:idempotencyKey`

Tra cứu trạng thái đơn đăng ký từ Redis (`enrollment:status:{idempotencyKey}`).

- **Auth:** Public
- **Response (`200 OK` — ví dụ khi chờ duyệt `BR-01`):**

```json
{
  "success": true,
  "code": "PENDING_CREDIT_APPROVAL",
  "message": "Pending manager approval",
  "data": {
    "idempotency_key": "ENR-TEST-001",
    "job_id": "ENR-TEST-001",
    "status": "PENDING_APPROVAL",
    "odoo_code": "PENDING_CREDIT_APPROVAL",
    "odoo_message": "Pending manager approval",
    "data": {
      "order_id": 1042,
      "order_name": "SO-2026-01042",
      "student_code": "STU-0089",
      "requested_debt": 5500000,
      "credit_limit": 5000000,
      "status": "PENDING_APPROVAL",
      "approval_request_id": "APR-2026-0055"
    },
    "telegram_message_id": 99401,
    "updated_at": "2026-12-12T07:30:01.000Z"
  },
  "timestamp": "2026-12-12T07:30:02.000Z"
}
```

- **Errors:** `404 ERR_ENROLLMENT_NOT_FOUND`.

---

### 3.4–3.6. Payment Webhooks (`payment`, `vietqr`, `momo`)

Ba endpoint chia sẻ cùng `PaymentWebhookDto` (`src/webhook/dto/payment-webhook.dto.ts`) và `WebhookService.processPaymentWebhook`:

| Endpoint | `forcedGateway` truyền vào `WebhookService` | Yêu cầu trường `gateway` |
| :--- | :--- | :--- |
| `POST /api/v1/hub/webhooks/payment` | `undefined` | Bắt buộc (`gateway` không được rỗng/khoảng trắng, nếu thiếu trả `400 ERR_VALIDATION_FAILED`) |
| `POST /api/v1/hub/webhooks/vietqr` | `dto.gateway \|\| "VIETQR"` | Tùy chọn (mặc định `"VIETQR"`) |
| `POST /api/v1/hub/webhooks/momo` | `dto.gateway \|\| "MOMO"` | Tùy chọn (mặc định `"MOMO"`) |

- **Auth:** Public
- **Request Body:**

```json
{
  "idempotency_key": "PAY-VIETQR-TXN99887766",
  "gateway": "VIETQR",
  "transaction_ref": "FT2634699887766",
  "order_name": "SO-2026-01042",
  "amount": 5500000,
  "paid_at": "2026-12-12T07:35:12Z"
}
```

- **Validation Rules:** `amount >= 1`, `paid_at` chuẩn ISO 8601, `idempotency_key`/`transaction_ref`/`order_name` không rỗng.
- **Response (`200 OK` — lần đầu & replay cache 24h):**

```json
{
  "success": true,
  "code": "PAYMENT_RECORDED",
  "message": "Ghi nhận thanh toán thành công.",
  "data": {
    "order_name": "SO-2026-01042",
    "payment_id": 508,
    "remaining_debt": 0,
    "order_status": "PAID_FULL",
    "einvoice_triggered": true
  },
  "timestamp": "2026-12-12T07:35:13Z"
}
```

- **Response (`409 Conflict` — giao dịch đang xử lý song song):**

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
  "timestamp": "2026-12-12T07:35:12.500Z"
}
```

- **Upstream Errors:** Khi Odoo trả lỗi hoặc timeout (`15000ms`), `WebhookService` gọi `DEL idempotency:payment:{key}` rồi trả mã lỗi upstream (`502 ERR_ODOO_UNAVAILABLE` hoặc mã từ Odoo).

---

### 3.7. `POST /api/v1/hub/notifications/asset-maintenance`

Nhận cảnh báo bảo trì thiết bị từ Odoo AMS Cron, hoặc cảnh báo sai lệch AP nếu payload chứa `maintenance_type = "AP_RECONCILIATION_DISCREPANCY"` hoặc các trường `reconciliation_id`, `po_number`, `discrepancies`.

- **Auth:** `X-Internal-Api-Key` (bắt buộc)
- **DTO:** `AssetMaintenanceAlertDto` (chứa đầy đủ cả `summary` và `message` để vượt qua `ValidationPipe whitelist: true` — regression **BUG-001**)
- **Request Body (ví dụ AMS):**

```json
{
  "alert_id": "AMS-ALERT-20261212-01",
  "asset_code": "KIT-SPIKE-012",
  "asset_name": "LEGO Education SPIKE Prime #12",
  "branch_name": "Cơ sở Hà Nội 01",
  "maintenance_type": "PREVENTIVE_CYCLE",
  "due_date": "2026-12-20",
  "usage_hours": 120
}
```

- **Response (`200 OK` — `NOTIFICATION_DISPATCHED`):**

```json
{
  "success": true,
  "code": "NOTIFICATION_DISPATCHED",
  "message": "Đã gửi cảnh báo bảo trì tới nhóm Telegram Kỹ thuật & Vận hành.",
  "data": {
    "alert_id": "AMS-ALERT-20261212-01",
    "telegram_message_id": 99402
  },
  "timestamp": "2026-12-12T08:00:00.000Z"
}
```

- **Errors:** `401 ERR_UNAUTHORIZED`, `401 ERR_SERVICE_SECRET_NOT_CONFIGURED`, `400 ERR_VALIDATION_FAILED`.

---

### 3.8. `POST /api/v1/hub/notifications/ap-discrepancy`

Endpoint chuyên biệt nhận cảnh báo sai lệch đối soát 3 chiều (`BR-04`) từ dịch vụ Java AP Engine.

- **Auth:** `X-Internal-Api-Key` (bắt buộc)
- **DTO:** `ApDiscrepancyAlertDto` (`alert_id` tùy chọn -> mặc định `"AP-{reconciliation_id}"`; `severity` tùy chọn -> mặc định `"HIGH"`)
- **Lưu ý triển khai (`NotificationController`):** Trong bản `v1.0.0`, hàm `dispatchApDiscrepancyAlert` ánh xạ `summary: dto.summary` sang `AssetMaintenanceAlertDto` (chưa forward `dto.message`); caller nên truyền trường `summary` khi gọi endpoint này hoặc dùng `/notifications/asset-maintenance` (nơi giữ cả `summary` lẫn `message`).
- **Request Body:**

```json
{
  "alert_id": "AP-DISC-REC-001",
  "reconciliation_id": "REC-20261212-0019",
  "po_number": "PO-2026-0032",
  "supplier_invoice_number": "0000843",
  "vendor_name": "Công ty Thiết bị STEAM Việt Nam",
  "severity": "HIGH",
  "summary": "Phát hiện sai lệch số lượng 8 (GRN) vs 10 (Hóa đơn)",
  "discrepancies": [
    {
      "product_code": "KIT-SPIKE-PRIME",
      "reason": "QUANTITY_EXCEEDS_GRN"
    }
  ]
}
```

- **Response (`200 OK` — `NOTIFICATION_DISPATCHED`):**

```json
{
  "success": true,
  "code": "NOTIFICATION_DISPATCHED",
  "message": "Đã gửi cảnh báo sai lệch đối soát 3 chiều tới nhóm Telegram Kế toán.",
  "data": {
    "alert_id": "AP-DISC-REC-001",
    "telegram_message_id": 99403
  },
  "timestamp": "2026-12-12T08:05:00.000Z"
}
```

---

### 3.9. `POST /api/v1/hub/telegram/simulate-approval`

Giả lập Quản lý bấm nút inline `[Phê duyệt]` hoặc `[Từ chối]` trên Telegram khi kiểm thử E2E / `MOCK_MODE`.

- **Auth:** Public (Test/Mock)
- **DTO:** `SimulateApprovalDto` (`decision`: `"APPROVED"` | `"REJECTED"`)
- **Request Body:**

```json
{
  "approval_request_id": "APR-2026-0055",
  "approval_type": "TUITION_CREDIT_LIMIT",
  "reference_code": "SO-2026-01042",
  "decision": "APPROVED",
  "approver_telegram_id": "882910442",
  "approver_name": "Quản lý Chi nhánh (Telegram)",
  "note": "Đồng ý cho trả góp 2 đợt"
}
```

- **Response (`200 OK` — chuyển tiếp nguyên Envelope từ Odoo BPM API):**

```json
{
  "success": true,
  "code": "APPROVAL_PROCESSED",
  "message": "Phê duyệt chứng từ thành công.",
  "data": {
    "approval_request_id": "APR-2026-0055",
    "reference_code": "SO-2026-01042",
    "new_document_status": "CONFIRMED"
  },
  "timestamp": "2026-12-12T08:10:00.000Z"
}
```

---

### 3.10. `POST /api/v1/hub/telegram/simulate-checkin`

Giả lập Giảng viên gõ lệnh `/checkin` trên Telegram khi kiểm thử E2E / `MOCK_MODE`.

- **Auth:** Public (Test/Mock)
- **DTO:** `SimulateCheckinDto`
- **Request Body:**

```json
{
  "instructor_code": "EMP-GV-012",
  "classroom_code": "CLS-HN01-T7CN",
  "session_code": "SES-20261212-01",
  "checkin_time": "2026-12-12T07:50:00Z",
  "telegram_user_id": "554433221"
}
```

- **Response (`200 OK` — chuyển tiếp nguyên Envelope từ Odoo HRM API):**

```json
{
  "success": true,
  "code": "CHECKIN_RECORDED",
  "message": "OK",
  "data": {
    "session_code": "SES-20261212-01",
    "instructor_name": "Lê Hoàng Nam",
    "assigned_assets": ["LAP-001", "PRJ-002"],
    "attendance_status": "IN_PROGRESS"
  },
  "timestamp": "2026-12-12T07:50:01Z"
}
```

---

## 4. Vòng đời Khóa Redis (Redis Key Lifecycle)

| Key Pattern | Khởi tạo / Ghi đè | Giá trị lưu | TTL | Hành vi khi lỗi / hết hạn |
| :--- | :--- | :--- | :--- | :--- |
| `enrollment:status:{idempotency_key}` | `EnrollmentController` (`QUEUED`) -> `EnrollmentProcessor` (`CONFIRMED` / `PENDING_APPROVAL` / `FAILED`) | JSON `CachedEnrollmentStatus` | `86400s` (24h) | `GET` trả `404 ERR_ENROLLMENT_NOT_FOUND` sau khi hết hạn. Nếu `status == "FAILED"`, `POST` tiếp theo được phép tạo job mới. |
| `idempotency:payment:{idempotency_key}` | `WebhookService`: `SET key "LOCKED" NX EX 60` -> `SET key JSON EX 86400` | `"LOCKED"` -> JSON `ApiEnvelope<OdooPaymentResponseData>` | `60s` (lock) / `86400s` (cache) | Lỗi Odoo/mạng -> `DEL key` ngay để retry. Process crash -> lock tự nhả sau `60s`. Request đồng thời -> `409 ERR_PAYMENT_IN_PROGRESS`. |
| `tg:approval:{approval_request_id}` | `TelegramBotService.sendApprovalNotification` | JSON `StoredApprovalContext` (`approval_request_id`, `approval_type`, `reference_code`) | `604800s` (7 ngày) | Nếu hết hạn, callback Telegram fallback về `approval_type = "TUITION_CREDIT_LIMIT"` và `reference_code = approval_request_id`. |

*(Lưu ý: BullMQ tự quản lý thêm các khóa nội bộ `bull:enrollment_queue:*` trên cùng Redis instance).*

---

## 5. Lệnh Kiểm thử E2E Sẵn sàng Chạy

### 5.1. `curl` (Linux / macOS / Git Bash)

```bash
# 1. Health check
curl -sS http://localhost:3000/health

# 2. Enqueue enrollment (HTTP 202) & Poll status
curl -sS -X POST http://localhost:3000/api/v1/hub/enrollments \
  -H "Content-Type: application/json" \
  -d '{
    "idempotency_key": "ENR-TEST-001",
    "source_channel": "LANDING_PAGE_STEAM",
    "student": {
      "full_name": "Nguyen Minh Khoi",
      "phone": "0912345678",
      "email": "khoi.nm@example.com",
      "parent_name": "Nguyen Van Hung",
      "parent_phone": "0987654321"
    },
    "course_code": "STEAM-ROBOTICS-101",
    "classroom_code": "CLS-HN01-T7CN",
    "tuition_fee": 8500000,
    "paid_amount": 3000000,
    "payment_method": "VIETQR"
  }'

curl -sS http://localhost:3000/api/v1/hub/enrollments/ENR-TEST-001

# 3. Payment webhook (VietQR)
curl -sS -X POST http://localhost:3000/api/v1/hub/webhooks/vietqr \
  -H "Content-Type: application/json" \
  -d '{
    "idempotency_key": "PAY-VIETQR-TXN99887766",
    "transaction_ref": "FT2634699887766",
    "order_name": "SO-2026-01042",
    "amount": 5500000,
    "paid_at": "2026-12-12T07:35:12Z"
  }'

# 4. AP discrepancy alert (requires X-Internal-Api-Key)
curl -sS -X POST http://localhost:3000/api/v1/hub/notifications/ap-discrepancy \
  -H "Content-Type: application/json" \
  -H "X-Internal-Api-Key: replace_with_internal_secret" \
  -d '{
    "reconciliation_id": "REC-20261212-0019",
    "po_number": "PO-2026-0032",
    "supplier_invoice_number": "0000843",
    "summary": "Phat hien sai lech 8 vs 10",
    "discrepancies": [{"product_code": "KIT-SPIKE-PRIME", "reason": "QUANTITY_EXCEEDS_GRN"}]
  }'
```

### 5.2. PowerShell (`Invoke-RestMethod` — Windows)

```powershell
$baseUrl = "http://localhost:3000"
$apiKey  = "replace_with_internal_secret"

# 1. Health check
Invoke-RestMethod -Uri "$baseUrl/health" -Method Get

# 2. Enqueue enrollment & Poll status
$enrollBody = @{
  idempotency_key = "ENR-TEST-001"
  source_channel  = "LANDING_PAGE_STEAM"
  student = @{
    full_name    = "Nguyen Minh Khoi"
    phone        = "0912345678"
    email        = "khoi.nm@example.com"
    parent_name  = "Nguyen Van Hung"
    parent_phone = "0987654321"
  }
  course_code    = "STEAM-ROBOTICS-101"
  classroom_code = "CLS-HN01-T7CN"
  tuition_fee    = 8500000
  paid_amount    = 3000000
  payment_method = "VIETQR"
} | ConvertTo-Json -Depth 5

Invoke-RestMethod -Uri "$baseUrl/api/v1/hub/enrollments" -Method Post -ContentType "application/json" -Body $enrollBody
Invoke-RestMethod -Uri "$baseUrl/api/v1/hub/enrollments/ENR-TEST-001" -Method Get

# 3. Payment webhook (MoMo)
$payBody = @{
  idempotency_key = "PAY-MOMO-TXN00112233"
  transaction_ref = "MM2634600112233"
  order_name      = "SO-2026-01042"
  amount          = 5500000
  paid_at         = "2026-12-12T07:35:12Z"
} | ConvertTo-Json

Invoke-RestMethod -Uri "$baseUrl/api/v1/hub/webhooks/momo" -Method Post -ContentType "application/json" -Body $payBody

# 4. AP discrepancy alert (protected by X-Internal-Api-Key)
$apBody = @{
  alert_id                = "AP-DISC-REC-001"
  maintenance_type        = "AP_RECONCILIATION_DISCREPANCY"
  reconciliation_id       = "REC-20261212-0019"
  po_number               = "PO-2026-0032"
  supplier_invoice_number = "0000843"
  message                 = "Phat hien sai lech 8 vs 10"
  discrepancies           = @(@{ product_code = "KIT-SPIKE-PRIME"; reason = "QUANTITY_EXCEEDS_GRN" })
} | ConvertTo-Json -Depth 4

Invoke-RestMethod -Uri "$baseUrl/api/v1/hub/notifications/asset-maintenance" `
  -Method Post `
  -Headers @{ "X-Internal-Api-Key" = $apiKey } `
  -ContentType "application/json" `
  -Body $apBody

# 5. Simulate Telegram approval & instructor checkin (MOCK_MODE)
$aprBody = @{
  approval_request_id = "APR-2026-0055"
  reference_code      = "SO-2026-01042"
  decision            = "APPROVED"
} | ConvertTo-Json

Invoke-RestMethod -Uri "$baseUrl/api/v1/hub/telegram/simulate-approval" -Method Post -ContentType "application/json" -Body $aprBody

$checkinBody = @{
  instructor_code = "EMP-GV-012"
  classroom_code  = "CLS-HN01-T7CN"
  session_code    = "SES-20261212-01"
} | ConvertTo-Json

Invoke-RestMethod -Uri "$baseUrl/api/v1/hub/telegram/simulate-checkin" -Method Post -ContentType "application/json" -Body $checkinBody
```
