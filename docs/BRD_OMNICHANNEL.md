# Business Requirements Document (BRD) — Omnichannel Integration, Payment Idempotency & Telegram BPM Hub

- **Project:** `project-2-omnichannel-hub` (`omnichannel-hub`)
- **Domain:** STEAM Education ERP Ecosystem — Async Absorption, Payment Idempotency & Remote BPM Layer
- **Stack:** TypeScript / NestJS 10 / BullMQ 5 / Redis 7 / Telegraf 4
- **Document Owner:** Technical Business Analyst (BA × DEV × TEST)
- **Status:** Baseline v1.0 (Aligned with implemented NestJS source & `node:test` suite)

---

## 1. Executive Summary & Business Problem

Trong chiến dịch tuyển sinh Flashsale của hệ thống giáo dục STEAM (nhiều cơ sở, lớp học giới hạn sĩ số và bộ kit Robotics đi kèm), luồng tiếp nhận đơn đăng ký, đối soát thanh toán và phê duyệt vận hành gặp 3 nút thắt nghiêm trọng:

1. **Flashsale Traffic Bursts (Quá tải đồng bộ):** Lưu lượng đăng ký từ Landing Page tăng đột biến trong khung giờ vàng gây nghẽn worker đồng bộ của Odoo Core (`odoo-core`), dẫn tới HTTP 504 timeout cho phụ huynh hoặc tạo nhiều bản ghi học viên trùng lặp khi người dùng bấm gửi lại.
2. **Duplicate Bank Webhook Risk (Rủi ro hạch toán trùng thanh toán):** Các cổng thanh toán VietQR và MoMo có cơ chế retry tự động khi gặp độ trễ mạng. Nếu không có khóa lũy đẳng nguyên tử (atomic idempotency lock), một giao dịch 5,500,000 VND có thể bị hạch toán 2 lần vào công nợ học phí và kích hoạt xuất nhầm 2 hóa đơn điện tử.
3. **Slow Manual Approvals & Field Operations Latency (Độ trễ phê duyệt & vận hành lớp học):**
   - Đơn đăng ký vượt hạn mức nợ cho phép (**BR-01:** `> 5,000,000 VND`) phải chờ Quản lý chi nhánh đăng nhập vào ERP để duyệt thủ công, làm mất cơ hội giữ chỗ.
   - Giảng viên tại phòng học khó báo cáo nhận lớp/kiểm tra thiết bị (laptop, kit Robotics) tức thời; cảnh báo bảo trì thiết bị (AMS) và sai lệch đối soát 3 chiều công nợ nhà cung cấp (**BR-04** từ `ap-reconciliation`) không tới được đúng nhóm Telegram phụ trách theo thời gian thực.

**Mục tiêu giải pháp:** Xây dựng `omnichannel-hub` như một **Async Absorption & BPM Orchestration Hub** tách biệt tải đột biến khỏi Odoo Core, bảo vệ tuyệt đối giao dịch thanh toán bằng Redis `SET NX EX`, và đưa luồng phê duyệt/cảnh báo ra Telegram Bot (hỗ trợ cả `LIVE` và `MOCK_MODE` để kiểm thử E2E không phụ thuộc API bên ngoài).

---

## 2. Stakeholders & Personas

| Vai trò | Kênh tương tác | Nhu cầu nghiệp vụ chính |
| :--- | :--- | :--- |
| **Phụ huynh / Học viên** | Landing Page -> `POST /api/v1/hub/enrollments` | Đăng ký nhanh không bị timeout khi Flashsale; tra cứu trạng thái giữ chỗ theo `idempotency_key`. |
| **Cổng thanh toán (VietQR / MoMo)** | Webhook -> `POST /api/v1/hub/webhooks/{payment,vietqr,momo}` | Nhận HTTP 200 nhất quán dù gửi lại webhook nhiều lần; không tạo giao dịch trùng trên ERP. |
| **Quản lý Chi nhánh / Kế toán trưởng** | Telegram Bot (`TELEGRAM_MANAGER_CHAT_ID`) | Nhận thông báo đơn vượt hạn mức nợ **BR-01** kèm nút `[Phê duyệt]` / `[Từ chối]` và cảnh báo sai lệch đối soát **BR-04**. |
| **Giảng viên** | Telegram Bot lệnh `/checkin` | Check-in ca dạy nhanh từ điện thoại và nhận danh sách thiết bị phòng học đã được phân bổ. |
| **Kỹ thuật & Vận hành (AMS)** | Telegram Bot (`TELEGRAM_TECH_CHAT_ID`) | Nhận cảnh báo bảo trì định kỳ thiết bị theo giờ sử dụng từ Odoo AMS Cron. |
| **Odoo Core & Java AP Engine** | Internal REST API (`X-Internal-Api-Key`) | Giao tiếp đồng bộ/bất đồng bộ theo Envelope Pattern (`snake_case` JSON). |

---

## 3. Business Rules (Quy tắc Nghiệp vụ Cốt lõi)

| Rule ID | Tên quy tắc | Mô tả chi tiết & Điều kiện kích hoạt | Hành vi hệ thống |
| :--- | :--- | :--- | :--- |
| **BR-01** | **Hạn mức Công nợ Học phí (Tuition Credit Limit)** | Hạn mức nợ mặc định của học viên là **5,000,000 VND**. Khi `OdooClientService.createEnrollment` trả về HTTP `202` hoặc `code = PENDING_CREDIT_APPROVAL`. | `EnrollmentProcessor` lưu trạng thái `PENDING_APPROVAL` vào Redis (`TTL 24h`) và gọi `TelegramBotService.sendApprovalNotification` kèm inline callback `APR:APPROVED:{id}` / `APR:REJECTED:{id}`. |
| **BR-02** | **Lũy đẳng Tuyển sinh (Enrollment Deduplication)** | Mỗi yêu cầu từ Landing Page mang `idempotency_key` duy nhất. | `EnrollmentController` kiểm tra `enrollment:status:{key}`. Nếu đã tồn tại và `status !== 'FAILED'`, trả `HTTP 202 ENROLLMENT_QUEUED` mà không tạo job thứ 2; BullMQ dùng `jobId = idempotency_key`, `attempts = 3`, exponential backoff `2000ms`. |
| **FR-OMS-04** | **Lũy đẳng Webhook Thanh toán (Payment Idempotency)** | Mọi webhook thanh toán từ VietQR/MoMo phải kiểm tra khóa Redis `idempotency:payment:{key}` bằng `SET NX EX 60`. | Lần 1: khóa `LOCKED`, gọi Odoo, lưu Envelope kết quả `EX 86400`. Lần lặp lại khi đã hoàn tất: trả kết quả cache `HTTP 200` không gọi Odoo. Đang xử lý song song (`LOCKED`): trả `HTTP 409 ERR_PAYMENT_IN_PROGRESS`. Lỗi Odoo/mạng: `DEL` khóa để cho phép retry. |
| **BR-04** | **Định tuyến Cảnh báo Sai lệch Đối soát 3 chiều (AP Discrepancy)** | Khi payload từ `ap-reconciliation` (Java) hoặc Odoo có `maintenance_type = AP_RECONCILIATION_DISCREPANCY` hoặc có `reconciliation_id` / `po_number` / `discrepancies`. | Định tuyến tới `TELEGRAM_MANAGER_CHAT_ID` (fallback `TELEGRAM_TECH_CHAT_ID`), giữ nguyên trường `message` và `summary` qua `ValidationPipe` whitelist (khắc phục **BUG-001**). |
| **BR-05** | **An toàn Chế độ Giả lập (`MOCK_MODE`)** | Khi `TELEGRAM_BOT_TOKEN` rỗng hoặc bằng `dummy_token`. | Không khởi tạo Telegraf polling ra Internet; sinh `telegram_message_id` nội bộ (`99401+`), ghi log đầy đủ nội dung & nút bấm, mở luồng kiểm thử E2E qua `/telegram/simulate-approval` và `/telegram/simulate-checkin`. |

---

## 4. Functional & Non-Functional Requirements

### 4.1. Functional Requirements (FR)

| Req ID | Module | Mô tả yêu cầu chức năng | Endpoint / Thành phần |
| :--- | :--- | :--- | :--- |
| **FR-HUB-01** | `EnrollmentModule` | Tiếp nhận yêu cầu đăng ký khóa học (`snake_case` DTO validation), đẩy vào BullMQ `enrollment_queue` và trả `HTTP 202 ENROLLMENT_QUEUED`. | `POST /api/v1/hub/enrollments` |
| **FR-HUB-02** | `EnrollmentModule` | Tra cứu trạng thái xử lý đơn đăng ký từ Redis (`QUEUED`, `CONFIRMED`, `PENDING_APPROVAL`, `FAILED`), trả `404 ERR_ENROLLMENT_NOT_FOUND` nếu không tồn tại. | `GET /api/v1/hub/enrollments/:idempotencyKey` |
| **FR-HUB-03** | `EnrollmentProcessor` | Worker tiêu thụ `enrollment_queue`, chuyển tiếp sang Odoo `/api/v1/erp/oms/enrollments`, kích hoạt Telegram Approval nếu `PENDING_CREDIT_APPROVAL`, lưu trạng thái `FAILED` khi hết `3` lần thử. | `EnrollmentProcessor.process` |
| **FR-HUB-04** | `WebhookModule` | Tiếp nhận webhook thanh toán tổng quát, VietQR, MoMo với khóa Redis `SET NX EX 60`, replay kết quả cache `TTL 24h`, trả `409` nếu xung đột đồng thời, giải phóng khóa khi lỗi upstream. | `POST /api/v1/hub/webhooks/{payment,vietqr,momo}` |
| **FR-HUB-05** | `TelegramBotModule` | Phê duyệt từ xa qua Telegram inline button (`APR:APPROVED|REJECTED:{id}`) hoặc endpoint mô phỏng `/simulate-approval`, tra cứu context từ `tg:approval:{id}` và gọi Odoo `/api/v1/erp/bpm/approvals/decision`. | `POST /api/v1/hub/telegram/simulate-approval` & Telegraf action |
| **FR-HUB-06** | `TelegramBotModule` | Giảng viên check-in ca dạy qua lệnh `/checkin <instructor_code> <classroom_code> <session_code>` hoặc `/simulate-checkin`, gọi Odoo `/api/v1/erp/hrm/instructor-checkin`. | `POST /api/v1/hub/telegram/simulate-checkin` & Telegraf command |
| **FR-HUB-07** | `NotificationController` | Tiếp nhận cảnh báo bảo trì thiết bị AMS và cảnh báo sai lệch đối soát 3 chiều AP, bắt buộc xác thực `X-Internal-Api-Key` bằng `timingSafeEqual`. | `POST /api/v1/hub/notifications/asset-maintenance`, `/ap-discrepancy` |
| **FR-HUB-08** | `CommonModule` | Cung cấp endpoint kiểm tra sức khỏe `/health` (`UP`/`DEGRADED` theo Redis `PING`) và chuẩn hóa mọi HTTP/validation exception thành Envelope Pattern. | `GET /health`, `AllExceptionsFilter` |

### 4.2. Non-Functional Requirements (NFR)

| Req ID | Nhóm | Yêu cầu cụ thể |
| :--- | :--- | :--- |
| **NFR-HUB-01** | **Chuẩn Contract & Bảo mật** | Toàn bộ JSON keys dùng `snake_case`; mọi response dùng Envelope Pattern (`success`, `code`, `message`, `data`/`errors`, `timestamp`). So sánh `X-Internal-Api-Key` chống timing attack bằng `crypto.timingSafeEqual`; không hardcode secret trong code/compose. |
| **NFR-HUB-02** | **Độ tin cậy & Khả năng phục hồi** | BullMQ retry 3 lần (`exponential` backoff `2000ms`); Redis connection tự động `retryStrategy`; Payment lock tự hết hạn sau `60s` nếu tiến trình crash. |
| **NFR-HUB-03** | **Khả năng đóng gói Production (BUG-009)** | `Dockerfile` dùng multi-stage build (`builder` chạy `npm install` + `npm run build`; `production` chỉ cài production dependencies và chạy `CMD ["node", "dist/main"]`), đi kèm `healthcheck` trên `/health`. |
| **NFR-HUB-04** | **Tính tự trị kiểm thử** | Chế độ `MOCK_MODE` cho phép chạy toàn bộ nghiệp vụ và unit test (`node:test`) độc lập không cần kết nối Telegram API hay Odoo thật. |

---

## 5. System Architecture Overview

```mermaid
flowchart LR
    LP["Landing Page (Flashsale)"] -->|"POST /enrollments"| EC["EnrollmentController"]
    EC -->|"Add job (jobId=key)"| Q["BullMQ: enrollment_queue (Redis)"]
    Q -->|"Consume + Retry 3x"| EP["EnrollmentProcessor"]
    EP -->|"POST /erp/oms/enrollments"| ODOO["Project 1: Odoo Core"]
    EP -->|"BR-01 PENDING_CREDIT_APPROVAL"| TG["TelegramBotService (LIVE / MOCK_MODE)"]

    GW["VietQR / MoMo Gateway"] -->|"POST /webhooks/*"| WC["WebhookController"]
    WC -->|"SET NX EX 60"| WS["WebhookService (Idempotency Guard)"]
    WS -->|"First-time only"| ODOO

    ODOO -->|"AMS Alert (X-Internal-Api-Key)"| NC["NotificationController"]
    AP["Project 3B: Java AP Engine"] -->|"BR-04 Discrepancy (X-Internal-Api-Key)"| NC
    NC --> TG

    TG -->|"Inline Approval /checkin"| ODOO
```

---

## 6. Success Metrics & Traceability

- **0% Duplicate Payment Posting:** 100% webhook trùng `idempotency_key` được chặn tại Redis trước khi chạm Odoo Core (`WebhookService`).
- **0% Dropped Flashsale Requests:** 100% request hợp lệ nhận `HTTP 202` tức thì và được lưu vết trạng thái trong Redis tối thiểu `24h`.
- **100% Contract Alignment:** Truy vết đầy đủ từ Business Rules -> Functional Requirements -> Modules -> Test Cases tại [RTM_HUB.csv](./RTM_HUB.csv) và [TEST_CASES_HUB.csv](./TEST_CASES_HUB.csv).
