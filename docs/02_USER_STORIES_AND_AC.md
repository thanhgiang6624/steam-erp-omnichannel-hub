# 02 — User Stories, Acceptance Criteria & Telegram Bot UX Spec

> **[BA hay viết]** · **Methodology:** INVEST User Stories + Gherkin (`Given / When / Then`) + Telegram Bot UX Spec (`LIVE` & `MOCK_MODE`)

- **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`) · **Baseline:** `v1.0.0`
- **Cross-References:** [01_BRD_AND_PROCESS_FLOW.md](./01_BRD_AND_PROCESS_FLOW.md) · [03_API_DATA_AND_ERROR_SPEC.md](./03_API_DATA_AND_ERROR_SPEC.md) · [04_RTM.csv](./04_RTM.csv) · [05_TEST_CASES.csv](./05_TEST_CASES.csv)

---

## 1. Danh mục 8 INVEST User Stories

| Story ID | Domain / Module | Quy tắc | Endpoint / Thành phần | Liên kết `TC-*` |
| :--- | :--- | :--- | :--- | :--- |
| **US-HUB-01** | Enrollment / BullMQ | `BR-02`, `FR-HUB-01..03` | `POST/GET /api/v1/hub/enrollments`, `EnrollmentProcessor` | `TC-001`, `TC-002`, `TC-003`, `TC-HUB-004`, `TC-HUB-008` |
| **US-HUB-02** | Payment Webhook | `FR-OMS-04`, `FR-HUB-04` | `POST /api/v1/hub/webhooks/{payment,vietqr,momo}` | `TC-015`, `TC-HUB-005` |
| **US-HUB-03** | Payment Idempotency | `FR-OMS-04`, `FR-HUB-04` | `WebhookService` (Redis 24h cache replay) | `TC-016` |
| **US-HUB-04** | Concurrency & Retry | `FR-OMS-04`, `NFR-HUB-02` | `WebhookService` (`409 LOCKED` & `DEL` on failure) | `TC-017`, `TC-018` |
| **US-HUB-05** | Telegram HITL Approval | `BR-01`, `BR-05`, `FR-HUB-05` | `TelegramBotService` (`LIVE` / `MOCK_MODE`), `/simulate-approval` | `TC-006`, `TC-HUB-006`, `TC-HUB-010` |
| **US-HUB-06** | Instructor Field Ops | `BR-05`, `FR-HUB-06` | Telegram `/checkin`, `/simulate-checkin` | `TC-048` |
| **US-HUB-07** | AMS Ops Alerting | `FR-HUB-07`, `FR-HUB-08`, `NFR-HUB-01` | `POST /api/v1/hub/notifications/asset-maintenance`, `GET /health` | `TC-051`, `TC-HUB-007` |
| **US-HUB-08** | AP Discrepancy Routing | `BR-04`, `FR-HUB-07` | `POST /api/v1/hub/notifications/ap-discrepancy`, `/asset-maintenance` | `TC-039`, `TC-051` |

### Kiểm chứng tiêu chí INVEST
- **I (Independent):** Mỗi story gắn với 1 module/hành vi độc lập (`Enrollment`, `Webhook`, `TelegramBot`, `Notification`).
- **N (Negotiable):** TTL (`60s`, `86400s`, `604800s`), retry (`3`), backoff (`2000ms`), chat ID đều có thể tinh chỉnh qua config/env.
- **V (Valuable):** Bảo vệ trực tiếp KPI: `p95 <= 150ms`, `0%` trùng thanh toán, duyệt nợ di động tức thời, cảnh báo **BR-04** đúng kênh.
- **E (Estimable):** Rõ ràng DTO, Redis key, HTTP code và Envelope code trong [03_API_DATA_AND_ERROR_SPEC.md](./03_API_DATA_AND_ERROR_SPEC.md).
- **S (Small):** Đủ gọn để hoàn thiện và kiểm thử tự động theo từng module.
- **T (Testable):** `100%` Gherkin scenarios ánh xạ trực tiếp sang `TC-*` trong [05_TEST_CASES.csv](./05_TEST_CASES.csv).

---

## 2. Chi tiết User Stories & Gherkin Acceptance Criteria

### US-HUB-01: Flashsale Enrollment Async Absorption qua BullMQ

> **As a** Phụ huynh đăng ký khóa học từ Landing Page trong giờ Flashsale,  
> **I want** hệ thống tiếp nhận đơn tức thì vào hàng đợi bất đồng bộ và trả mã tra cứu theo `idempotency_key`,  
> **So that** tôi không gặp timeout (`HTTP 504`) hay bị tạo trùng đơn khi bấm gửi lại nhiều lần.

- **Source:** `src/enrollment/enrollment.controller.ts`, `src/enrollment/enrollment.processor.ts`, `src/enrollment/dto/create-enrollment.dto.ts`

```gherkin
Feature: Flashsale Enrollment Async Absorption (BullMQ)

  Scenario: Tiếp nhận đơn đăng ký lần đầu và đẩy vào enrollment_queue (TC-001)
    Given payload CreateEnrollmentDto hợp lệ với idempotency_key "ENR-TEST-001"
      And Redis không tồn tại khóa "enrollment:status:ENR-TEST-001"
    When client gửi POST /api/v1/hub/enrollments
    Then hệ thống đẩy 1 job "process-enrollment" vào BullMQ queue "enrollment_queue" với jobId "ENR-TEST-001", attempts 3, backoff exponential 2000ms, removeOnComplete 1000, removeOnFail 1000
      And lưu JSON trạng thái "QUEUED" vào Redis key "enrollment:status:ENR-TEST-001" với TTL 86400s (24h)
      And trả về HTTP 202 với Envelope success=true, code="ENROLLMENT_QUEUED", data.status="QUEUED"

  Scenario: Chống tạo trùng job khi gửi lại cùng idempotency_key đang hoạt động (TC-002)
    Given Redis đã lưu "enrollment:status:ENR-TEST-001" với status="QUEUED" (khác "FAILED")
    When client gửi lại POST /api/v1/hub/enrollments với cùng idempotency_key "ENR-TEST-001"
    Then hệ thống KHÔNG thêm job thứ hai vào "enrollment_queue"
      And trả về HTTP 202 với Envelope success=true, code="ENROLLMENT_QUEUED"

  Scenario: Tra cứu trạng thái đơn hợp lệ và trả 404 khi không tìm thấy (TC-003)
    Given Redis có khóa "enrollment:status:ENR-TEST-001" và không có "enrollment:status:UNKNOWN-KEY"
    When client gửi GET /api/v1/hub/enrollments/ENR-TEST-001
    Then hệ thống trả về HTTP 200 với dữ liệu cache của "ENR-TEST-001"
    When client gửi GET /api/v1/hub/enrollments/UNKNOWN-KEY
    Then hệ thống trả về HTTP 404 với Envelope success=false, code="ERR_ENROLLMENT_NOT_FOUND"

  Scenario: Ghi nhận trạng thái FAILED khi hết 3 lần retry (TC-HUB-004)
    Given OdooClientService.createEnrollment ném lỗi kết nối ở lần thử cuối (attemptsMade=2, attempts=3)
    When EnrollmentProcessor.process thực thi job "ENR-FAIL-01"
    Then hệ thống lưu status="FAILED" cùng đối tượng error { code, message } vào "enrollment:status:ENR-FAIL-01" với TTL 86400s
      And rethrow lỗi để BullMQ ghi nhận failed job (cho phép gửi lại cùng key vì status == "FAILED")

  Scenario: Từ chối payload sai định dạng qua Global ValidationPipe (TC-HUB-008)
    Given payload đăng ký có email sai định dạng hoặc tuition_fee < 0
    When client gửi POST /api/v1/hub/enrollments
    Then AllExceptionsFilter trả về HTTP 400 với success=false, code="ERR_VALIDATION_FAILED" và mảng errors[].field
```

---

### US-HUB-02: Xử lý Webhook Thanh toán Lần đầu & Cache 24h (`SET NX EX 60`)

> **As a** Cổng thanh toán (VietQR / MoMo),  
> **I want** giao dịch thanh toán hợp lệ đầu tiên được khóa nguyên tử, chuyển tiếp đúng 1 lần sang Odoo Core và lưu kết quả trong 24 giờ,  
> **So that** học phí được hạch toán chính xác và kích hoạt hóa đơn điện tử an toàn.

- **Source:** `src/webhook/webhook.controller.ts`, `src/webhook/webhook.service.ts`, `src/webhook/dto/payment-webhook.dto.ts`

```gherkin
Feature: First-Time Payment Webhook Processing with Redis Lock

  Scenario: Xử lý lần đầu webhook thanh toán qua VietQR hoặc MoMo (TC-015)
    Given PaymentWebhookDto hợp lệ với idempotency_key "PAY-VIETQR-TXN99887766", amount=5500000
      And Redis không tồn tại khóa "idempotency:payment:PAY-VIETQR-TXN99887766"
    When cổng thanh toán gửi POST /api/v1/hub/webhooks/vietqr (hoặc /momo, /payment)
    Then WebhookService thực thi SET "idempotency:payment:PAY-VIETQR-TXN99887766" "LOCKED" NX EX 60 thành công
      And gọi OdooClientService.forwardPaymentWebhook đúng 1 lần tới POST /api/v1/erp/oms/payments/webhook
      And ghi đè Redis key bằng JSON Envelope kết quả với TTL 86400s (24h)
      And trả về HTTP 200 với Envelope success=true, code="PAYMENT_RECORDED", data.order_status="PAID_FULL"

  Scenario: Từ chối webhook tổng quát thiếu trường gateway (TC-HUB-005)
    Given request gửi tới POST /api/v1/hub/webhooks/payment với gateway="   "
    When WebhookService.processPaymentWebhook kiểm tra trường gateway
    Then hệ thống ném BadRequestException trước khi tạo khóa Redis
      And trả về HTTP 400 với Envelope success=false, code="ERR_VALIDATION_FAILED", errors[0].field="gateway"
```

---

### US-HUB-03: Replay Kết quả Thanh toán khi Webhook Trùng lặp (Idempotent Hit)

> **As a** Kế toán trưởng & Cổng thanh toán,  
> **I want** mọi webhook gửi lặp lại sau khi giao dịch đã hoàn tất được trả lại ngay kết quả đã cache từ Redis mà không gọi Odoo Core,  
> **So that** hệ thống đảm bảo tỷ lệ hạch toán trùng thanh toán bằng `0%`.

```gherkin
Feature: Duplicate Payment Webhook Replay from 24h Redis Cache

  Scenario: Webhook gửi lại sau khi giao dịch đã xử lý thành công (TC-016)
    Given Redis key "idempotency:payment:PAY-VIETQR-TXN99887766" đang lưu JSON Envelope với payment_id=508 (TTL <= 86400s)
    When cổng thanh toán gửi lại POST /api/v1/hub/webhooks/payment với cùng idempotency_key "PAY-VIETQR-TXN99887766"
    Then lệnh Redis SET ... NX EX 60 trả về null
      And WebhookService đọc JSON Envelope đã cache từ Redis
      And trả về HTTP 200 với code="PAYMENT_RECORDED", data.payment_id=508
      And số lần gọi OdooClientService.forwardPaymentWebhook giữ nguyên bằng 1
```

---

### US-HUB-04: Chặn Xung đột Đồng thời (`HTTP 409`) & Giải phóng Khóa khi Lỗi Upstream (`DEL`)

> **As a** Kỹ sư Tích hợp (Integration Engineer),  
> **I want** yêu cầu trùng đến đồng thời khi khóa đang giữ `"LOCKED"` nhận `HTTP 409`, đồng thời khóa được xóa ngay (`DEL`) khi Odoo gặp lỗi tạm thời,  
> **So that** không xảy ra race condition ghi đè dữ liệu và cổng thanh toán có thể retry thành công sau sự cố mạng.

```gherkin
Feature: Payment Lock Conflict Handling and Upstream Failure Recovery

  Scenario: Chặn request trùng lặp đến đồng thời khi giao dịch đang xử lý (TC-017)
    Given Redis key "idempotency:payment:PAY-CONCURRENT-01" đang giữ giá trị "LOCKED" (TTL 60s)
    When một request thứ hai gửi POST /api/v1/hub/webhooks/payment với idempotency_key "PAY-CONCURRENT-01"
    Then WebhookService phát hiện rawValue === "LOCKED" và KHÔNG gọi OdooClientService
      And trả về HTTP 409 với Envelope success=false, code="ERR_PAYMENT_IN_PROGRESS"

  Scenario: Giải phóng khóa Redis bằng DEL khi Odoo Core gặp lỗi (TC-018)
    Given Redis chưa có khóa "idempotency:payment:PAY-RETRY-01"
      And OdooClientService.forwardPaymentWebhook thất bại ở lần 1 và thành công ở lần 2
    When webhook lần 1 được gửi tới hub
    Then khối catch gọi DEL "idempotency:payment:PAY-RETRY-01" và rethrow lỗi (HTTP 502 ERR_ODOO_UNAVAILABLE)
    When cổng thanh toán retry lần 2 với cùng idempotency_key "PAY-RETRY-01"
    Then hệ thống chiếm lại khóa SET NX EX 60 thành công
      And gọi Odoo nhận payment_id=509, cache kết quả TTL 86400s và trả HTTP 200 PAYMENT_RECORDED
```

---

### US-HUB-05: Phê duyệt Hạn mức Nợ Học phí qua Telegram HITL (`BR-01`, `LIVE` & `MOCK_MODE`)

> **As a** Quản lý Chi nhánh,  
> **I want** nhận thông báo kèm nút inline `[Phê duyệt]` / `[Từ chối]` trên Telegram khi đơn vượt hạn mức nợ `5,000,000 VND`, và chạy được an toàn ở `MOCK_MODE` khi test offline,  
> **So that** tôi ra quyết định giữ chỗ lớp học ngay trên điện thoại, còn đội QA kiểm thử E2E không phụ thuộc API Telegram.

```gherkin
Feature: Telegram Human-in-the-Loop Credit Approval (LIVE & MOCK_MODE)

  Scenario: Kích hoạt thông báo duyệt hạn mức nợ khi Odoo trả PENDING_CREDIT_APPROVAL (TC-006)
    Given OdooClientService.createEnrollment trả HTTP 202 với code="PENDING_CREDIT_APPROVAL", requested_debt=5500000, credit_limit=5000000, approval_request_id="APR-2026-0055"
    When EnrollmentProcessor.process xử lý job
    Then TelegramBotService lưu context vào Redis key "tg:approval:APR-2026-0055" với TTL 604800s (7 ngày)
      And gửi thông báo HTML kèm callbacks "APR:APPROVED:APR-2026-0055" và "APR:REJECTED:APR-2026-0055"
      And EnrollmentProcessor lưu status="PENDING_APPROVAL" kèm telegram_message_id (ví dụ 99401) vào Redis TTL 86400s

  Scenario: Tự động kích hoạt MOCK_MODE khi thiếu TELEGRAM_BOT_TOKEN (TC-HUB-010)
    Given biến môi trường TELEGRAM_BOT_TOKEN rỗng hoặc bằng "dummy_token" (case-insensitive)
    When TelegramBotService được khởi tạo
    Then service.isMockMode() trả về true và KHÔNG launch Telegraf polling ra api.telegram.org
      And sinh telegram_message_id tăng tuần tự bắt đầu từ 99401

  Scenario: Xử lý quyết định phê duyệt qua callback hoặc /simulate-approval (TC-HUB-006)
    Given Redis lưu "tg:approval:APR-2026-0055" với reference_code="SO-2026-01042"
    When Quản lý bấm inline button "APR:APPROVED:APR-2026-0055" hoặc QA gọi POST /api/v1/hub/telegram/simulate-approval
    Then TelegramBotService khôi phục context và gọi POST /api/v1/erp/bpm/approvals/decision
      And trả về HTTP 200 với Envelope code="APPROVAL_PROCESSED" và data.new_document_status
```

---

### US-HUB-06: Giảng viên Check-in Ca dạy qua Telegram `/checkin`

> **As a** Giảng viên tại cơ sở đào tạo STEAM,  
> **I want** gửi lệnh `/checkin <instructor_code> <classroom_code> <session_code>` ngay trên Telegram,  
> **So that** ca dạy được chấm công tức thời và tôi thấy danh sách thiết bị phòng học đã bàn giao (`assigned_assets`).

```gherkin
Feature: Instructor Mobile Check-in via Telegram

  Scenario: Check-in hợp lệ qua /checkin hoặc /simulate-checkin (TC-048)
    Given Giảng viên "EMP-GV-012", lớp "CLS-HN01-T7CN", buổi "SES-20261212-01"
    When gửi "/checkin EMP-GV-012 CLS-HN01-T7CN SES-20261212-01" hoặc POST /api/v1/hub/telegram/simulate-checkin
    Then TelegramBotService gọi POST /api/v1/erp/hrm/instructor-checkin trên Odoo Core
      And trả về HTTP 200 với code="CHECKIN_RECORDED", data.assigned_assets=["LAP-001", "PRJ-002"], data.attendance_status="IN_PROGRESS"

  Scenario: Hướng dẫn cú pháp khi thiếu tham số /checkin (LIVE)
    Given tin nhắn có ít hơn 4 token (ví dụ "/checkin EMP-GV-012")
    When command handler "checkin" xử lý
    Then bot KHÔNG gọi Odoo Core và phản hồi hướng dẫn cú pháp "/checkin <instructor_code> <classroom_code> <session_code>"
```

---

### US-HUB-07: Cảnh báo Bảo trì Thiết bị AMS & `/health` Probe

> **As a** Hệ thống Odoo AMS Cron & Đội Kỹ thuật Vận hành,  
> **I want** cảnh báo bảo trì chỉ được chấp nhận khi mang header `X-Internal-Api-Key` hợp lệ và chuyển tới `TELEGRAM_TECH_CHAT_ID`,  
> **So that** thiết bị được bảo trì đúng hạn mà không bị spam từ nguồn không xác thực.

```gherkin
Feature: Authenticated AMS Alert Routing & Health Probe

  Scenario: Từ chối yêu cầu thiếu hoặc sai X-Internal-Api-Key (TC-051)
    Given server đã cấu hình INTERNAL_SERVICE_SECRET="secret_2026"
    When client gọi POST /api/v1/hub/notifications/asset-maintenance không có hoặc sai X-Internal-Api-Key
    Then InternalApiKeyGuard so sánh bằng crypto.timingSafeEqual thất bại
      And trả về HTTP 401 với Envelope success=false, code="ERR_UNAUTHORIZED"

  Scenario: Từ chối khi server chưa cấu hình secret môi trường
    Given cả INTERNAL_SERVICE_SECRET và ODOO_API_KEY đều rỗng
    When client gọi endpoint notification được bảo vệ
    Then trả về HTTP 401 với code="ERR_SERVICE_SECRET_NOT_CONFIGURED"

  Scenario: Probe sức khỏe /health phản ánh kết nối Redis (TC-HUB-007)
    When Docker healthcheck gọi GET /health
    Then trả HTTP 200 code="HEALTHY" (UP/CONNECTED) nếu Redis PING trả "PONG", hoặc code="DEGRADED" (DEGRADED/DISCONNECTED) nếu lỗi
```

---

### US-HUB-08: Định tuyến Cảnh báo Sai lệch Đối soát 3 Chiều AP (`BR-04`, Regression `BUG-001`)

> **As a** Kế toán trưởng,  
> **I want** cảnh báo sai lệch PO / GRN / Hóa đơn NCC từ Java AP Engine giữ nguyên đầy đủ `message` / `summary` và định tuyến tới nhóm Quản lý/Kế toán (`TELEGRAM_MANAGER_CHAT_ID`),  
> **So that** tôi kịp thời khóa thanh toán tự động cho các hóa đơn vượt dung sai (`> 0.5%`) hoặc vượt số lượng nhập kho.

```gherkin
Feature: AP 3-Way Matching Discrepancy Alert Routing (BR-04 / BUG-001 Regression)

  Scenario: Bảo toàn trường message/summary qua ValidationPipe whitelist (TC-039)
    Given ValidationPipe cấu hình whitelist=true, transform=true, enableImplicitConversion=true
      And payload từ Java AP có maintenance_type="AP_RECONCILIATION_DISCREPANCY", reconciliation_id="REC-20261212-0019", po_number="PO-2026-0032", supplier_invoice_number="0000843", message="Phát hiện sai lệch 8 vs 10"
      And header X-Internal-Api-Key hợp lệ
    When gửi POST /api/v1/hub/notifications/asset-maintenance
    Then ValidationPipe KHÔNG loại bỏ trường "message" và "summary"
      And TelegramBotService chọn TELEGRAM_MANAGER_CHAT_ID và nội dung chứa "Phát hiện sai lệch 8 vs 10" + "PO-2026-0032"
      And trả về HTTP 200 với code="NOTIFICATION_DISPATCHED"

  Scenario: Gửi cảnh báo qua endpoint chuyên biệt /notifications/ap-discrepancy
    Given payload ApDiscrepancyAlertDto hợp lệ với summary và header X-Internal-Api-Key hợp lệ
    When gửi POST /api/v1/hub/notifications/ap-discrepancy
    Then NotificationController chuẩn hóa alert_id mặc định "AP-{reconciliation_id}", severity="HIGH", maintenance_type="AP_RECONCILIATION_DISCREPANCY"
      And trả về HTTP 200 với code="NOTIFICATION_DISPATCHED"
```

---

## 3. Telegram Bot UX & Inline Keyboard Specification

### 3.1. Chế độ Vận hành (`MOCK_MODE` vs `LIVE`)
- **`MOCK_MODE`:** Tự kích hoạt khi `TELEGRAM_BOT_TOKEN` rỗng hoặc `'dummy_token'` (hoặc fallback khi thiếu `targetChatId` / chưa khởi tạo bot). Không gọi `api.telegram.org`, trả `mode: "MOCK"`, sinh `telegram_message_id` tăng tuần tự từ `99401+`, ghi log HTML + danh sách nút bấm.
- **`LIVE`:** Khởi chạy `bot.launch()` bất đồng bộ (nếu lỗi mạng chỉ log error và fallback an toàn, không crash server). Bật `parse_mode: 'HTML'`.

### 3.2. Template #1 — Phê duyệt Hạn mức Nợ Học phí (`BR-01`)
- **Đích nhận:** `TELEGRAM_MANAGER_CHAT_ID`
- **Inline Keyboard (tối ưu trong giới hạn 64-byte callback data của Telegram):**
  - `✅ Phê duyệt` -> `APR:APPROVED:{approval_request_id}`
  - `❌ Từ chối` -> `APR:REJECTED:{approval_request_id}`
- **Nội dung HTML:**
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
- **Phản hồi UX:** Toast `Đã xử lý: {APPROVED|REJECTED}` + Reply trạng thái chứng từ mới; nếu lỗi Odoo: Toast `Lỗi đồng bộ Odoo!` + Reply mô tả lỗi.

### 3.3. Template #2 — Lệnh Giảng viên Check-in (`/checkin`)
- **Cú pháp:** `/checkin <instructor_code> <classroom_code> <session_code>`
- **Ví dụ:** `/checkin EMP-GV-012 CLS-HN01-T7CN SES-20261212-01`
- **Phản hồi thành công:**
  ```text
  ✅ Check-in thành công!
  Giảng viên: {instructor_name}
  Buổi học: {session_code}
  Thiết bị sẵn sàng: {assigned_assets joined by ', ' | 'Không có'}
  ```

### 3.4. Template #3 — Cảnh báo Bảo trì Thiết bị (AMS)
- **Đích nhận:** `TELEGRAM_TECH_CHAT_ID` (fallback `TELEGRAM_MANAGER_CHAT_ID`)
- **Nội dung HTML:**
  ```text
  🛠️ CẢNH BÁO BẢO TRÌ THIẾT BỊ (AMS)
  • Mã cảnh báo: {alert_id}
  • Thiết bị: {asset_name} ({asset_code})
  • Cơ sở: {branch_name}
  • Loại bảo trì: {maintenance_type | PREVENTIVE_CYCLE}
  • Hạn bảo trì: {due_date}
  • Số giờ sử dụng: {usage_hours} giờ
  ```

### 3.5. Template #4 — Cảnh báo Sai lệch Đối soát 3 Chiều AP (`BR-04`)
- **Đích nhận:** `TELEGRAM_MANAGER_CHAT_ID` (fallback `TELEGRAM_TECH_CHAT_ID`)
- **Nội dung HTML:**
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
