# 03 — API Contract, Redis/BullMQ Data Spec & Error Catalog

> **[DEV cần BA viết]** · **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`) · **Base URL:** `http://localhost:3000` · **Payload:** `snake_case` JSON + Envelope Pattern

- **Validation (`src/main.ts`):** Global `ValidationPipe({ whitelist: true, transform: true, enableImplicitConversion: true })`
- **Exception Filter:** `AllExceptionsFilter` (`src/common/filters/http-exception.filter.ts`)
- **Cross-References:** [01_BRD_AND_PROCESS_FLOW.md](./01_BRD_AND_PROCESS_FLOW.md) · [02_USER_STORIES_AND_AC.md](./02_USER_STORIES_AND_AC.md) · [05_TEST_CASES.csv](./05_TEST_CASES.csv)

---

## 1. JSON Envelope Pattern & Security Guard

### 1.1. Success & Error Envelope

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

### 1.2. `InternalApiKeyGuard` (`src/common/guards/internal-api-key.guard.ts`)
- **Header:** `X-Internal-Api-Key`
- **Server Secrets:** `INTERNAL_SERVICE_SECRET` hoặc `ODOO_API_KEY` (đọc từ `ConfigService`, `trim()`).
- **Chống Timing Attack:** Chuyển sang `Buffer.from(..., 'utf8')`, kiểm tra độ dài và gọi **`crypto.timingSafeEqual`**.
- **Fail-Closed:** Nếu cả hai biến môi trường đều trống -> ném `401 ERR_SERVICE_SECRET_NOT_CONFIGURED`.
- **Sai/Thiếu Header:** ném `401 ERR_UNAUTHORIZED`.

---

## 2. Full 10 REST Endpoints Summary

| # | Method | Path | Success HTTP | Auth | Controller / DTO |
| :--- | :--- | :--- | :---: | :--- | :--- |
| 1 | `GET` | `/health` | `200` | Public | `HealthController` |
| 2 | `POST` | `/api/v1/hub/enrollments` | `202` | Public | `EnrollmentController` / `CreateEnrollmentDto` |
| 3 | `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | `200` | Public | `EnrollmentController` |
| 4 | `POST` | `/api/v1/hub/webhooks/payment` | `200` | Public | `WebhookController` / `PaymentWebhookDto` (`gateway` bắt buộc) |
| 5 | `POST` | `/api/v1/hub/webhooks/vietqr` | `200` | Public | `WebhookController` / `PaymentWebhookDto` (mặc định `"VIETQR"`) |
| 6 | `POST` | `/api/v1/hub/webhooks/momo` | `200` | Public | `WebhookController` / `PaymentWebhookDto` (mặc định `"MOMO"`) |
| 7 | `POST` | `/api/v1/hub/notifications/asset-maintenance` | `200` | `X-Internal-Api-Key` | `NotificationController` / `AssetMaintenanceAlertDto` |
| 8 | `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `200` | `X-Internal-Api-Key` | `NotificationController` / `ApDiscrepancyAlertDto` |
| 9 | `POST` | `/api/v1/hub/telegram/simulate-approval` | `200` | Public (Test/Mock) | `NotificationController` / `SimulateApprovalDto` |
| 10 | `POST` | `/api/v1/hub/telegram/simulate-checkin` | `200` | Public (Test/Mock) | `NotificationController` / `SimulateCheckinDto` |

---

## 3. Chi tiết Payload từng Endpoint

### 3.1. `GET /health`
Trả `200` với `code: "HEALTHY"` (`status: "UP"`, `redis: "CONNECTED"`) khi Redis `PING` trả `"PONG"`, hoặc `code: "DEGRADED"` (`status: "DEGRADED"`, `redis: "DISCONNECTED"`) khi lỗi.

### 3.2. `POST /api/v1/hub/enrollments` (`HTTP 202`)
Validation: `idempotency_key`, `source_channel`, `course_code`, `classroom_code`, `payment_method` không rỗng; `student.email` hợp lệ; `tuition_fee >= 0`, `paid_amount >= 0`.

```json
{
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
}
```

### 3.3. `GET /api/v1/hub/enrollments/:idempotencyKey` (`HTTP 200` / `404`)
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

### 3.4–3.6. `POST /api/v1/hub/webhooks/{payment,vietqr,momo}` (`HTTP 200` / `400` / `409`)
Validation: `idempotency_key`, `transaction_ref`, `order_name` không rỗng; `amount >= 1`; `paid_at` ISO 8601. Trên `/payment`, `gateway` bắt buộc không rỗng (`400 ERR_VALIDATION_FAILED`).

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

Phản hồi thành công (`200 PAYMENT_RECORDED`):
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

### 3.7. `POST /api/v1/hub/notifications/asset-maintenance` (`X-Internal-Api-Key`)
Hỗ trợ cả AMS alert lẫn AP discrepancy alert (`AssetMaintenanceAlertDto` khai báo đầy đủ cả `summary` lẫn `message`, khắc phục **BUG-001**):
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

### 3.8. `POST /api/v1/hub/notifications/ap-discrepancy` (`X-Internal-Api-Key`)
> **Lưu ý hợp đồng (`RISK-01`):** Trong `src/telegram-bot/notification.controller.ts` bản `v1.0.0`, `dispatchApDiscrepancyAlert` ánh xạ `summary: dto.summary` sang `AssetMaintenanceAlertDto` (chưa map `message: dto.message`). Caller trên `/ap-discrepancy` nên truyền `summary` (hoặc gọi `/asset-maintenance` nếu truyền `message`).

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
    { "product_code": "KIT-SPIKE-PRIME", "reason": "QUANTITY_EXCEEDS_GRN" }
  ]
}
```

### 3.9–3.10. Telegram Simulation Endpoints (`MOCK_MODE` / E2E)
- `POST /api/v1/hub/telegram/simulate-approval`: `{ approval_request_id, approval_type?, reference_code, decision: "APPROVED"|"REJECTED", approver_telegram_id?, approver_name?, note? }` -> `200 APPROVAL_PROCESSED`.
- `POST /api/v1/hub/telegram/simulate-checkin`: `{ instructor_code, classroom_code, session_code, checkin_time?, telegram_user_id? }` -> `200 CHECKIN_RECORDED`.

---

## 4. Redis Key Schema & BullMQ Retry Configuration

### 4.1. Redis Key & TTL Schema

| Key Pattern | Writer | Stored Value | TTL | Behavior on Error / Expiry |
| :--- | :--- | :--- | :---: | :--- |
| `enrollment:status:{idempotency_key}` | `EnrollmentController` / `EnrollmentProcessor` | JSON `CachedEnrollmentStatus` (`QUEUED`, `CONFIRMED`, `PENDING_APPROVAL`, `FAILED`) | `86400s` (24h) | `GET` trả `404` khi hết hạn. Nếu `status == "FAILED"`, `POST` tiếp theo được phép tạo job mới. |
| `idempotency:payment:{idempotency_key}` | `WebhookService` | `"LOCKED"` -> JSON `ApiEnvelope<OdooPaymentResponseData>` | `60s` (lock) / `86400s` (cache) | Lỗi Odoo -> `DEL` ngay để retry. Process crash -> tự hết hạn sau `60s`. Request đồng thời -> `409`. |
| `tg:approval:{approval_request_id}` | `TelegramBotService` | JSON `StoredApprovalContext` (`approval_request_id`, `approval_type`, `reference_code`) | `604800s` (7 ngày) | Hết hạn -> fallback `TUITION_CREDIT_LIMIT` và `reference_code = approval_request_id`. |

*(BullMQ tự quản lý thêm các khóa nội bộ `bull:enrollment_queue:*` trên cùng Redis instance).*

### 4.2. BullMQ Queue Configuration (`src/enrollment/enrollment.controller.ts`)

| Option | Giá trị | Ý nghĩa |
| :--- | :--- | :--- |
| Queue Name | `enrollment_queue` | Hàng đợi hấp thụ Flashsale |
| Job Name | `process-enrollment` | Tên tác vụ xử lý đơn đăng ký |
| `jobId` | `dto.idempotency_key` | Lớp chống trùng lặp thứ 2 tại BullMQ |
| `attempts` | `3` | Tổng số lần thử trước khi lưu `FAILED` |
| `backoff` | `{ type: 'exponential', delay: 2000 }` | Giãn cách retry: `2000ms` -> `4000ms` -> `8000ms` |
| `removeOnComplete` / `removeOnFail` | `1000` / `1000` | Giữ lại tối đa `1000` job gần nhất để debug |

---

## 5. Integration Sequence Diagrams (Mermaid)

### 5.1. Async Enrollment & `BR-01` Telegram Approval

```mermaid
sequenceDiagram
    autonumber
    actor Student as Hoc vien / Landing Page
    participant HubAPI as EnrollmentController
    participant Redis as Redis / BullMQ (enrollment_queue)
    participant Worker as EnrollmentProcessor
    participant Odoo as Odoo Core
    participant TG as TelegramBotService

    Student->>HubAPI: POST /api/v1/hub/enrollments (idempotency_key)
    HubAPI->>Redis: GET enrollment:status:{key} & Add job (jobId=key)
    HubAPI-->>Student: HTTP 202 ENROLLMENT_QUEUED
    Worker->>Redis: Consume job (attempts=3, exp 2000ms)
    Worker->>Odoo: POST /api/v1/erp/oms/enrollments
    alt Du dieu kien (No <= 5,000,000 VND)
        Odoo-->>Worker: HTTP 201 ENROLLMENT_CONFIRMED
        Worker->>Redis: SET status CONFIRMED (TTL 24h)
    else Vuot han muc no (BR-01)
        Odoo-->>Worker: HTTP 202 PENDING_CREDIT_APPROVAL
        Worker->>TG: sendApprovalNotification(approval_request_id)
        TG->>Redis: SET tg:approval:{id} (TTL 7d)
        TG-->>Worker: telegram_message_id (LIVE or MOCK)
        Worker->>Redis: SET status PENDING_APPROVAL (TTL 24h)
    end
```

### 5.2. Payment Webhook Idempotency (`SET NX EX 60`)

```mermaid
sequenceDiagram
    autonumber
    participant GW as VietQR / MoMo
    participant Hub as WebhookService
    participant Redis as Redis (idempotency:payment:{key})
    participant Odoo as Odoo Core

    GW->>Hub: POST /api/v1/hub/webhooks/vietqr
    Hub->>Redis: SET key "LOCKED" NX EX 60
    alt Lock Acquired (First Request)
        Redis-->>Hub: OK
        Hub->>Odoo: POST /api/v1/erp/oms/payments/webhook
        alt Odoo OK
            Odoo-->>Hub: HTTP 200 PAYMENT_RECORDED
            Hub->>Redis: SET key <JSON Envelope> EX 86400
            Hub-->>GW: HTTP 200 PAYMENT_RECORDED
        else Odoo Error / Timeout
            Hub->>Redis: DEL key (Release Lock)
            Hub-->>GW: HTTP 502 ERR_ODOO_UNAVAILABLE
        end
    else Lock Exists
        Hub->>Redis: GET key
        alt Value == "LOCKED"
            Hub-->>GW: HTTP 409 ERR_PAYMENT_IN_PROGRESS
        else Cached JSON
            Hub-->>GW: HTTP 200 Cached PAYMENT_RECORDED (No Odoo Call)
        end
    end
```

### 5.3. Internal Alerts (`AMS` & Java `AP BR-04`)

```mermaid
sequenceDiagram
    autonumber
    participant OdooCron as Odoo AMS Cron
    participant JavaAP as Java AP Engine (BR-04)
    participant Guard as InternalApiKeyGuard
    participant Ctrl as NotificationController
    participant TG as TelegramBotService

    OdooCron->>Guard: POST /notifications/asset-maintenance (X-Internal-Api-Key)
    Guard->>Ctrl: timingSafeEqual OK
    Ctrl->>TG: sendAssetMaintenanceAlert(AMS -> Tech Chat)
    TG-->>Ctrl: HTTP 200 NOTIFICATION_DISPATCHED

    JavaAP->>Guard: POST /notifications/ap-discrepancy (X-Internal-Api-Key)
    Guard->>Ctrl: timingSafeEqual OK
    Ctrl->>TG: sendAssetMaintenanceAlert(AP -> Manager Chat)
    TG-->>Ctrl: HTTP 200 NOTIFICATION_DISPATCHED
```

---

## 6. Error & Status Code Catalog

| Code | HTTP | Category | Module | Trigger Condition |
| :--- | :---: | :--- | :--- | :--- |
| `HEALTHY` | `200` | Success | `HealthController` | Redis `PING` trả `PONG` |
| `DEGRADED` | `200` | Warning | `HealthController` | Redis `PING` lỗi |
| `ENROLLMENT_QUEUED` | `202` | Success | `EnrollmentController` | Đẩy job mới vào BullMQ hoặc key non-`FAILED` đã cache |
| `ENROLLMENT_CONFIRMED` | `200` | Success | `EnrollmentProcessor` | Odoo xác nhận giữ chỗ trong hạn mức **BR-01** |
| `PENDING_CREDIT_APPROVAL` | `202` | Business Hold | `EnrollmentProcessor` | Vượt hạn mức nợ `5,000,000 VND`, đã đẩy Telegram card |
| `PAYMENT_RECORDED` | `200` | Success | `WebhookService` | Hạch toán lần đầu hoặc replay từ cache `24h` |
| `APPROVAL_PROCESSED` | `200` | Success | `TelegramBotService` | Quản lý bấm nút inline hoặc gọi `/simulate-approval` |
| `CHECKIN_RECORDED` | `200` | Success | `TelegramBotService` | Giảng viên gửi `/checkin` hoặc `/simulate-checkin` |
| `NOTIFICATION_DISPATCHED` | `200` | Success | `NotificationController` | Đã gửi cảnh báo AMS / AP tới nhóm Telegram |
| `ERR_VALIDATION_FAILED` | `400` | Client Error | `AllExceptionsFilter` / `WebhookService` | Sai DTO (`ValidationPipe`) hoặc thiếu `gateway` |
| `ERR_BAD_REQUEST` | `400` | Client Error | `AllExceptionsFilter` | JSON sai cú pháp hoặc `BadRequestException` |
| `ERR_UNAUTHORIZED` | `401` | Security | `InternalApiKeyGuard` | Thiếu hoặc sai `X-Internal-Api-Key` |
| `ERR_SERVICE_SECRET_NOT_CONFIGURED` | `401` | Config | `InternalApiKeyGuard` | Chưa cấu hình cả `INTERNAL_SERVICE_SECRET` & `ODOO_API_KEY` |
| `ERR_FORBIDDEN` | `403` | Security | `AllExceptionsFilter` | Lỗi phân quyền |
| `ERR_ENROLLMENT_NOT_FOUND` | `404` | Client Error | `EnrollmentController` | Không tìm thấy `enrollment:status:{key}` |
| `ERR_NOT_FOUND` | `404` | Client Error | `AllExceptionsFilter` | Route không tồn tại |
| `ERR_PAYMENT_IN_PROGRESS` | `409` | Concurrency | `WebhookService` | Webhook trùng khi khóa Redis đang giữ `"LOCKED"` |
| `ERR_CONFLICT` | `409` | Client Error | `AllExceptionsFilter` | `ConflictException` chung |
| `ERR_UNPROCESSABLE_ENTITY` | `422` | Business Error | `AllExceptionsFilter` | Từ chối nghiệp vụ từ Odoo Core |
| `ERR_ODOO_REQUEST_FAILED` | `502`/Up | Integration | `OdooClientService` | Odoo trả 4xx/5xx không kèm mã riêng |
| `ERR_ODOO_UNAVAILABLE` | `502` | Integration | `OdooClientService` | Lỗi mạng / timeout `15000ms` tới Odoo Core |
| `ERR_BAD_GATEWAY` | `502` | Integration | `AllExceptionsFilter` | `BadGatewayException` chung |
| `ERR_ENROLLMENT_PROCESSING` | `500` | Worker Error | `EnrollmentProcessor` | Lỗi non-HTTP khi xử lý job |
| `ERR_INTERNAL_SERVER` | `500` | Server Error | `AllExceptionsFilter` | Lỗi runtime chưa bắt |

---

## 7. Ready-to-Run `curl` & PowerShell Commands

### 7.1. `curl` (Bash / Git Bash)

```bash
# 1. Health check
curl -sS http://localhost:3000/health

# 2. Enqueue enrollment (HTTP 202) & poll status
curl -sS -X POST http://localhost:3000/api/v1/hub/enrollments \
  -H "Content-Type: application/json" \
  -d '{"idempotency_key":"ENR-TEST-001","source_channel":"LANDING_PAGE_STEAM","student":{"full_name":"Nguyen Minh Khoi","phone":"0912345678","email":"khoi.nm@example.com","parent_name":"Nguyen Van Hung","parent_phone":"0987654321"},"course_code":"STEAM-ROBOTICS-101","classroom_code":"CLS-HN01-T7CN","tuition_fee":8500000,"paid_amount":3000000,"payment_method":"VIETQR"}'

curl -sS http://localhost:3000/api/v1/hub/enrollments/ENR-TEST-001

# 3. Payment webhook (VietQR)
curl -sS -X POST http://localhost:3000/api/v1/hub/webhooks/vietqr \
  -H "Content-Type: application/json" \
  -d '{"idempotency_key":"PAY-VIETQR-TXN99887766","transaction_ref":"FT2634699887766","order_name":"SO-2026-01042","amount":5500000,"paid_at":"2026-12-12T07:35:12Z"}'

# 4. AP discrepancy alert (demo secret: demo_internal_secret_2026)
curl -sS -X POST http://localhost:3000/api/v1/hub/notifications/ap-discrepancy \
  -H "Content-Type: application/json" \
  -H "X-Internal-Api-Key: demo_internal_secret_2026" \
  -d '{"reconciliation_id":"REC-20261212-0019","po_number":"PO-2026-0032","supplier_invoice_number":"0000843","summary":"Phat hien sai lech 8 vs 10","discrepancies":[{"product_code":"KIT-SPIKE-PRIME","reason":"QUANTITY_EXCEEDS_GRN"}]}'
```

### 7.2. Windows PowerShell (`Invoke-RestMethod`)

```powershell
$baseUrl = "http://localhost:3000"
$apiKey  = "demo_internal_secret_2026"

Invoke-RestMethod -Uri "$baseUrl/health" -Method Get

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
  -Method Post -Headers @{ "X-Internal-Api-Key" = $apiKey } -ContentType "application/json" -Body $apBody
```
