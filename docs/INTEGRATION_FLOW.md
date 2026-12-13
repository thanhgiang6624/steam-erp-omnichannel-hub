# Tài liệu Luồng Tích hợp — Omnichannel Hub (`project-2-omnichannel-hub`)

Tài liệu mô tả chi tiết các luồng tương tác liên dịch vụ thông qua Mermaid.js Sequence Diagrams, tuân thủ hợp đồng `docs/API_SPEC.md` và `AGENTS.md`.

---

## 1. Luồng Tuyển sinh Bất đồng bộ qua BullMQ (`Enrollment Queue`)

Hấp thụ lưu lượng đột biến từ Landing Page qua hàng đợi `enrollment_queue` (Redis + BullMQ), đảm bảo chống trùng lặp theo `idempotency_key` và tự động kích hoạt luồng phê duyệt Telegram nếu công nợ vượt hạn mức **BR-01** (`> 5,000,000 VND`).

```mermaid
sequenceDiagram
    autonumber
    actor Student as Học viên / Landing Page
    participant HubAPI as NestJS EnrollmentController
    participant Redis as Redis / BullMQ (enrollment_queue)
    participant Worker as NestJS EnrollmentProcessor
    participant Odoo as Odoo Core (/api/v1/erp/oms/enrollments)
    participant TG as TelegramBotService

    Student->>HubAPI: POST /api/v1/hub/enrollments (idempotency_key)
    HubAPI->>Redis: Check enrollment:status:{idempotency_key}
    HubAPI->>Redis: Add job (jobId = idempotency_key)
    HubAPI-->>Student: HTTP 202 ENROLLMENT_QUEUED

    Worker->>Redis: Consume job from enrollment_queue
    Worker->>Odoo: POST /api/v1/erp/oms/enrollments (X-Internal-Api-Key, X-Idempotency-Key)

    alt Đủ điều kiện giữ chỗ (Nợ <= 5,000,000 VND)
        Odoo-->>Worker: HTTP 201 ENROLLMENT_CONFIRMED
        Worker->>Redis: Cache status CONFIRMED (TTL 24h)
    else Vượt hạn mức nợ (BR-01)
        Odoo-->>Worker: HTTP 202 PENDING_CREDIT_APPROVAL (approval_request_id)
        Worker->>TG: sendApprovalNotification(approval_request_id, order_name)
        TG->>Redis: Save tg:approval:{approval_request_id}
        TG-->>Worker: telegram_message_id (LIVE or MOCK)
        Worker->>Redis: Cache status PENDING_APPROVAL + telegram_message_id (TTL 24h)
    end

    Student->>HubAPI: GET /api/v1/hub/enrollments/{idempotency_key}
    HubAPI->>Redis: Get cached enrollment status
    HubAPI-->>Student: HTTP 200 Envelope (status & order data)
```

---

## 2. Luồng Bảo vệ Lũy đẳng Thanh toán (`Payment Webhook Idempotency`)

Ngăn chặn hạch toán trùng lặp khi cổng thanh toán (VietQR / MoMo) gửi lại webhook nhiều lần do timeout hoặc lỗi mạng (**FR-OMS-04**).

```mermaid
sequenceDiagram
    autonumber
    participant Gateway as VietQR / MoMo Gateway
    participant Hub as NestJS WebhookService
    participant Redis as Redis (idempotency:payment:{key})
    participant Odoo as Odoo Core (/api/v1/erp/oms/payments/webhook)

    Gateway->>Hub: POST /api/v1/hub/webhooks/payment (idempotency_key)
    Hub->>Redis: SET idempotency:payment:{key} "LOCKED" NX EX 60

    alt Lock acquired (Lần đầu tiên nhận key)
        Redis-->>Hub: OK
        Hub->>Odoo: POST /api/v1/erp/oms/payments/webhook (X-Internal-Api-Key, X-Idempotency-Key)
        alt Odoo xử lý thành công
            Odoo-->>Hub: HTTP 200 PAYMENT_RECORDED
            Hub->>Redis: SET idempotency:payment:{key} <JSON Envelope> EX 86400
            Hub-->>Gateway: HTTP 200 PAYMENT_RECORDED
        else Lỗi mạng / Lỗi Odoo
            Hub->>Redis: DEL idempotency:payment:{key} (Release lock)
            Hub-->>Gateway: HTTP 4xx/5xx Error Envelope
        end
    else Lock NOT acquired (Key đã tồn tại)
        Hub->>Redis: GET idempotency:payment:{key}
        alt Giá trị == "LOCKED" (Đang xử lý song song)
            Hub-->>Gateway: HTTP 409 ERR_PAYMENT_IN_PROGRESS
        else Đã có kết quả JSON được cache
            Hub-->>Gateway: HTTP 200 Cached PAYMENT_RECORDED (KHÔNG gọi lại Odoo)
        end
    end
```

---

## 3. Luồng Phê duyệt Từ xa & Check-in Giảng viên qua Telegram Bot

Hỗ trợ cả chế độ **LIVE** (Telegraf polling nhận callback inline button & lệnh `/checkin`) và chế độ **MOCK_MODE** (thông qua `/simulate-approval` và `/simulate-checkin`).

```mermaid
sequenceDiagram
    autonumber
    actor Manager as Quản lý Chi nhánh
    actor Instructor as Giảng viên
    participant TG as Telegram / Simulate Endpoint
    participant Service as TelegramBotService
    participant Redis as Redis (tg:approval:{id})
    participant Odoo as Odoo Core

    rect rgb(235, 245, 255)
        Note over Manager,Odoo: Luồng A: Phê duyệt Hạn mức Nợ / Mua sắm
        Manager->>TG: Bấm [Phê duyệt] / POST /telegram/simulate-approval
        TG->>Service: handleApprovalDecision(approval_request_id, APPROVED)
        Service->>Redis: Lookup context (reference_code, approval_type)
        Service->>Odoo: POST /api/v1/erp/bpm/approvals/decision
        Odoo-->>Service: HTTP 200 APPROVAL_PROCESSED (CONFIRMED)
        Service-->>TG: Trả thông báo cập nhật trạng thái
    end

    rect rgb(240, 255, 240)
        Note over Instructor,Odoo: Luồng B: Giảng viên Check-in Ca dạy
        Instructor->>TG: /checkin EMP-GV-012 CLS-HN01-T7CN SES-01 / POST /telegram/simulate-checkin
        TG->>Service: handleInstructorCheckin(...)
        Service->>Odoo: POST /api/v1/erp/hrm/instructor-checkin
        Odoo-->>Service: HTTP 200 CHECKIN_RECORDED (assigned_assets)
        Service-->>TG: Trả danh sách thiết bị phòng học đã sẵn sàng
    end
```

---

## 4. Luồng Cảnh báo Bảo trì Thiết bị (AMS) & Sai lệch Đối soát 3 Chiều (AP)

Cả Odoo Core (Cron Job bảo trì thiết bị) và Java AP Reconciliation Engine (phát hiện sai lệch **BR-04**) đều gọi qua API bảo mật `X-Internal-Api-Key` để đẩy cảnh báo tức thời lên Telegram.

```mermaid
sequenceDiagram
    autonumber
    participant OdooCron as Odoo Core (AMS Cron)
    participant JavaAP as Java AP Engine (BR-04)
    participant Guard as InternalApiKeyGuard
    participant Controller as NotificationController
    participant TG as TelegramBotService

    OdooCron->>Guard: POST /api/v1/hub/notifications/asset-maintenance (X-Internal-Api-Key)
    Guard->>Controller: Validated
    Controller->>TG: sendAssetMaintenanceAlert(PREVENTIVE_CYCLE)
    TG-->>Controller: { alert_id, telegram_message_id }
    Controller-->>OdooCron: HTTP 200 NOTIFICATION_DISPATCHED

    JavaAP->>Guard: POST /api/v1/hub/notifications/ap-discrepancy (X-Internal-Api-Key)
    Guard->>Controller: Validated
    Controller->>TG: sendAssetMaintenanceAlert(AP_RECONCILIATION_DISCREPANCY)
    TG-->>Controller: { alert_id, telegram_message_id }
    Controller-->>JavaAP: HTTP 200 NOTIFICATION_DISPATCHED
```
