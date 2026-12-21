# 01 — Business Requirements Document (BRD) & Process Flow

> **[BA hay viết]** · **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`) · **Stack:** TypeScript / NestJS 10 / BullMQ 5 / Redis 7 / Telegraf 4 / Docker Multi-Stage · **Baseline:** `v1.0.0`

- **Domain:** STEAM Education ERP Ecosystem — Async Absorption, Payment Idempotency & Telegram BPM Hub
- **Document Owner:** Technical Business Analyst (`BA × DEV × TEST`)
- **Cross-References:** [02_USER_STORIES_AND_AC.md](./02_USER_STORIES_AND_AC.md) · [03_API_DATA_AND_ERROR_SPEC.md](./03_API_DATA_AND_ERROR_SPEC.md) · [04_RTM.csv](./04_RTM.csv) · [05_TEST_CASES.csv](./05_TEST_CASES.csv) · [06_UAT_AND_DEFECT_LOG.md](./06_UAT_AND_DEFECT_LOG.md)

---

## 1. Executive Summary & Business Problem

Trong chiến dịch tuyển sinh **Flashsale** của chuỗi đào tạo STEAM đa chi nhánh (lớp học giới hạn sĩ số kèm bộ kit Robotics đắt tiền), luồng tích hợp giữa Landing Page, cổng thanh toán ngân hàng/ví điện tử và ERP lõi (`odoo-core`) gặp **3 nút thắt kinh doanh nghiêm trọng**:

1. **Flashsale Traffic Bursts (Nghẽn cổ chai đồng bộ):** Lưu lượng đăng ký từ Landing Page tăng đột biến trong khung giờ vàng gây quá tải worker đồng bộ của Odoo Core, dẫn tới `HTTP 504` timeout cho phụ huynh hoặc phát sinh **đơn đăng ký trùng lặp** khi người dùng bấm gửi lại nhiều lần.
2. **Duplicate Bank Webhook Risk (Rủi ro hạch toán trùng thanh toán):** Cổng thanh toán **VietQR** và **MoMo** tự động retry webhook khi gặp độ trễ mạng. Nếu thiếu khóa lũy đẳng nguyên tử (atomic lock), một giao dịch học phí `5,500,000 VND` có thể bị hạch toán **2 lần** vào công nợ và kích hoạt xuất nhầm 2 hóa đơn điện tử.
3. **Slow Manual Approvals & Siloed Alerts (Độ trễ phê duyệt & cảnh báo vận hành):**
   - Đơn đăng ký vượt hạn mức nợ học phí cho phép (**BR-01: `> 5,000,000 VND`**) phải chờ Quản lý chi nhánh đăng nhập ERP duyệt thủ công, làm mất cơ hội giữ chỗ lớp học.
   - Giảng viên tại phòng học khó check-in và kiểm tra thiết bị bàn giao tức thời; cảnh báo bảo trì thiết bị (**AMS**) và sai lệch đối soát 3 chiều công nợ nhà cung cấp (**BR-04** từ Java AP Engine) không đến được đúng nhóm Telegram phụ trách theo thời gian thực.

**Giải pháp:** `omnichannel-hub` đóng vai trò **Async Absorption Layer**, **Payment Idempotency Guard** và **Telegram BPM Orchestration Hub**, tách tải đột biến khỏi Odoo Core qua BullMQ, bảo vệ tuyệt đối giao dịch thanh toán qua Redis `SET NX EX 60`, và hỗ trợ vận hành song song `LIVE` lẫn `MOCK_MODE` để kiểm thử E2E/CI không phụ thuộc API bên ngoài.

---

## 2. Business Objectives & KPIs

| Objective ID | Mục tiêu Kinh doanh | KPI / Chỉ tiêu Đo lường | Cơ chế Đảm bảo Kỹ thuật |
| :--- | :--- | :--- | :--- |
| **BO-HUB-01** | Hấp thụ lưu lượng Flashsale không rớt đơn | `0%` dropped valid requests; `p95 <= 150ms` tại `POST /api/v1/hub/enrollments` (`HTTP 202`) | BullMQ `enrollment_queue` (`jobId = idempotency_key`), `3` retries, exponential backoff `2000ms` |
| **BO-HUB-02** | Tuyệt đối không hạch toán trùng học phí | **`0%` duplicate payments** khi VietQR/MoMo retry đồng thời hoặc gửi lại | Redis atomic `SET idempotency:payment:{key} "LOCKED" NX EX 60` + cache `24h` (`86400s`) + `DEL` khi lỗi upstream |
| **BO-HUB-03** | Rút ngắn SLA duyệt công nợ vượt hạn mức | Đẩy card phê duyệt **BR-01** ngay khi worker nhận `PENDING_CREDIT_APPROVAL` | Telegram inline buttons (`APR:APPROVED|REJECTED:{id}`) + Redis context `tg:approval:{id}` (`TTL 7 ngày`) |
| **BO-HUB-04** | Tập trung hóa cảnh báo vận hành đa hệ thống | `100%` cảnh báo nội bộ xác thực qua `X-Internal-Api-Key`, đúng nhóm nhận | `InternalApiKeyGuard` (`crypto.timingSafeEqual`) + định tuyến Kỹ thuật (AMS) vs Kế toán (AP **BR-04**) |
| **BO-HUB-05** | Sẵn sàng kiểm thử tự trị offline & CI/CD | `100%` unit test + standalone demo chạy không cần Redis/Odoo/Telegram thật | `MOCK_MODE` tự động, bộ test `node:test`, zero-dependency demo (`npm run demo`) |

---

## 3. Scope (In-Scope vs Out-of-Scope)

### 3.1. In-Scope (`project-2-omnichannel-hub`)
- Tiếp nhận đơn tuyển sinh bất đồng bộ (`POST /api/v1/hub/enrollments`), deduplication theo `idempotency_key` và tra cứu trạng thái (`GET /api/v1/hub/enrollments/:idempotencyKey`).
- Worker BullMQ tiêu thụ `enrollment_queue`, chuyển tiếp sang Odoo Core (`POST /api/v1/erp/oms/enrollments`), tự động kích hoạt thông báo phê duyệt Telegram khi **BR-01** phát sinh, lưu `FAILED` khi hết `3` lần thử.
- Bảo vệ lũy đẳng cho 3 webhook thanh toán (`/payment`, `/vietqr`, `/momo`) qua Redis `SET NX EX 60`, replay cache `24h`, trả `409` khi xung đột đồng thời, và `DEL` khóa khi Odoo lỗi.
- Tiếp nhận cảnh báo bảo trì AMS (`asset-maintenance`) và cảnh báo sai lệch đối soát 3 chiều AP (`ap-discrepancy` / `asset-maintenance`) có bảo vệ `X-Internal-Api-Key`.
- Tương tác Telegram Bot `LIVE` (Telegraf polling, callback inline buttons, `/checkin`) và `MOCK_MODE` (`/simulate-approval`, `/simulate-checkin`).
- Đóng gói Docker Multi-Stage production (`Dockerfile`, `docker-compose.yml`), `/health` probe, `AllExceptionsFilter` và Global `ValidationPipe`.

### 3.2. Out-of-Scope
- Lưu trữ dữ liệu giao dịch gốc (học viên, đơn hàng, thanh toán, hóa đơn điện tử) — thuộc **Odoo Core (Project 1)** và **E-Invoice Service (Project 3A)**.
- Thuật toán đối soát 3 chiều PO/GRN/Hóa đơn NCC và `immutable_audit_logs` — thuộc **Java AP Engine (Project 3B)**.
- Xác thực chữ ký HMAC riêng của VietQR/MoMo (ghi nhận trong `RISK-06` ở [06_UAT_AND_DEFECT_LOG.md](./06_UAT_AND_DEFECT_LOG.md) trước khi nhận tiền thật trên Production).
- Giao diện Portal Landing Page công khai cho phụ huynh.

---

## 4. Stakeholders & RACI Matrix

| Hoạt động / Hạng mục | Phụ huynh / Cổng TT | Technical BA | Backend DEV (NestJS) | QA / Test | Quản lý / Kế toán / GV | Tech Lead / DevOps |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Đặc tả BRD, `BR-01..BR-05`, Gherkin AC & RTM | I | **R / A** | C | C | C | I |
| Thiết kế JSON `snake_case`, Envelope & API Contract | I | **R** | **A** | C | I | C |
| Triển khai NestJS, BullMQ, Redis Lock & Telegraf | I | C | **R / A** | I | I | C |
| Xây dựng `node:test`, Regression & Standalone Demo | I | C | C | **R / A** | I | I |
| Phê duyệt hạn mức nợ **BR-01** & nhận cảnh báo **BR-04** | I | I | I | I | **R / A** | I |
| Check-in ca dạy `/checkin` & nhận danh sách thiết bị | I | I | I | I | **R** | I |
| Đóng gói Docker Multi-Stage, CI/CD & Production Secrets | I | I | C | I | I | **R / A** |

*(R = Responsible, A = Accountable, C = Consulted, I = Informed)*

---

## 5. As-Is vs To-Be Process Flow

### 5.1. As-Is (Hiện trạng Đồng bộ — Nhiều Điểm Nghẽn)

```mermaid
flowchart TD
    A["Phu huynh gui don Flashsale / Webhook VietQR-MoMo"] --> B["Odoo Core xu ly dong bo truc tiep"]
    B --> C{"Odoo co qua tai?"}
    C -->|"Co"| D["HTTP 504 Timeout -> Phu huynh & cong TT gui lai"]
    D --> E["Trung don hang / Hach toan trung 2 lan"]
    C -->|"Khong"| F{"Don co vuot han muc no BR-01?"}
    F -->|"Co"| G["Cho Quan ly dang nhap ERP duyet thu cong"]
    F -->|"Khong"| H["Xac nhan don & giu cho"]
```

### 5.2. To-Be (Kiến trúc `omnichannel-hub` — Hấp thụ Bất đồng bộ & Lũy đẳng)

```mermaid
flowchart TD
    S["Request toi omnichannel-hub"] --> T{"Loai luong tich hop?"}
    T -->|"Enrollment POST"| E1{"Redis enrollment:status co san va != FAILED?"}
    E1 -->|"Co"| E2["Tra HTTP 202 ENROLLMENT_QUEUED (Khong tao job moi)"]
    E1 -->|"Khong"| E3["Day BullMQ jobId=key (3 retries) & tra HTTP 202"]
    E3 --> E4["Worker goi Odoo Core"]
    E4 --> E5{"Odoo tra PENDING_CREDIT_APPROVAL?"}
    E5 -->|"Co (BR-01)"| E6["Luu tg:approval (7d) & push Telegram card"]
    E5 -->|"Khong"| E7["Cache CONFIRMED / FAILED (TTL 24h)"]

    T -->|"Webhook / Alert"| W1{"La Payment Webhook?"}
    W1 -->|"Co"| W2{"SET NX EX 60 thanh cong?"}
    W2 -->|"Co"| W3["Goi Odoo -> Cache 24h (hoac DEL neu loi)"]
    W2 -->|"Khong"| W4{"Gia tri == LOCKED?"}
    W4 -->|"Co"| W5["Tra HTTP 409 ERR_PAYMENT_IN_PROGRESS"]
    W4 -->|"Khong"| W6["Replay HTTP 200 tu cache (0 Odoo call)"]
    W1 -->|"Khong (Alert)"| A1{"X-Internal-Api-Key hop le?"}
    A1 -->|"Khong"| A2["Tra HTTP 401 ERR_UNAUTHORIZED"]
    A1 -->|"Co"| A3["Dinh tuyen Telegram Tech (AMS) / Manager (AP BR-04)"]
```

*(Lưu ý chuẩn Mermaid: mọi nút điều kiện `{...}` đều có tối đa **2 nhánh** đi ra).*

---

## 6. Business Rules (Quy tắc Nghiệp vụ Cốt lõi)

| Rule ID | Tên quy tắc | Điều kiện kích hoạt & Ngưỡng | Hành vi bắt buộc của hệ thống |
| :--- | :--- | :--- | :--- |
| **BR-01** | **Hạn mức Công nợ Học phí** | Hạn mức nợ mặc định **`5,000,000 VND`**. Khi `OdooClientService.createEnrollment` trả `HTTP 202` hoặc `code = PENDING_CREDIT_APPROVAL`. | `EnrollmentProcessor` lưu trạng thái `PENDING_APPROVAL` (TTL `24h`) và gọi `TelegramBotService.sendApprovalNotification` kèm nút `APR:APPROVED:{id}` / `APR:REJECTED:{id}`. |
| **BR-02** | **Lũy đẳng Tuyển sinh** | Mọi yêu cầu `POST /api/v1/hub/enrollments` mang `idempotency_key` duy nhất. | Kiểm tra `enrollment:status:{key}`. Nếu tồn tại và `status !== 'FAILED'`, trả `HTTP 202 ENROLLMENT_QUEUED` mà không tạo job thứ 2. BullMQ đặt `jobId = idempotency_key`, `attempts = 3`, backoff `exponential 2000ms`. |
| **FR-OMS-04** | **Lũy đẳng Webhook Thanh toán** | Mọi webhook tại `/payment`, `/vietqr`, `/momo` phải khóa nguyên tử `idempotency:payment:{key}` bằng `SET NX EX 60`. | Lần 1: khóa `LOCKED`, gọi Odoo, lưu Envelope `EX 86400`. Lặp lại sau hoàn tất: replay cache `HTTP 200`, không gọi Odoo. Đang `LOCKED`: `HTTP 409 ERR_PAYMENT_IN_PROGRESS`. Lỗi Odoo/mạng: `DEL` khóa để cho phép retry. |
| **BR-04** | **Cảnh báo Sai lệch Đối soát 3 Chiều (AP)** | Payload có `maintenance_type = AP_RECONCILIATION_DISCREPANCY` hoặc chứa `reconciliation_id` / `po_number` / `discrepancies`. | Định tuyến tới `TELEGRAM_MANAGER_CHAT_ID` (fallback `TELEGRAM_TECH_CHAT_ID`), bảo toàn trường `message` và `summary` qua `ValidationPipe whitelist: true` (**BUG-001** fix trên `/asset-maintenance`). |
| **BR-05** | **Chế độ An toàn `MOCK_MODE`** | `TELEGRAM_BOT_TOKEN` rỗng hoặc bằng `dummy_token` (không phân biệt hoa/thường). | Không launch Telegraf polling ra Internet; sinh `telegram_message_id` nội bộ từ `99401+`; ghi log đầy đủ HTML/buttons; mở kiểm thử E2E qua `/telegram/simulate-approval` và `/simulate-checkin`. |

---

## 7. Functional & Non-Functional Requirements

### 7.1. Functional Requirements (FR)

| Req ID | Module | Mô tả yêu cầu | Thành phần / Endpoint |
| :--- | :--- | :--- | :--- |
| **FR-HUB-01** | `EnrollmentModule` | Tiếp nhận đăng ký (`snake_case` DTO validation), đẩy BullMQ `enrollment_queue`, chống trùng job, trả `HTTP 202 ENROLLMENT_QUEUED`. | `POST /api/v1/hub/enrollments` |
| **FR-HUB-02** | `EnrollmentModule` | Tra cứu trạng thái đơn từ Redis (`QUEUED`, `CONFIRMED`, `PENDING_APPROVAL`, `FAILED`); `404 ERR_ENROLLMENT_NOT_FOUND` nếu không có. | `GET /api/v1/hub/enrollments/:idempotencyKey` |
| **FR-HUB-03** | `EnrollmentProcessor` | Consume `enrollment_queue`, gọi Odoo, kích hoạt Telegram **BR-01**, lưu `FAILED` khi hết `3` lần thử. | `EnrollmentProcessor.process` |
| **FR-HUB-04** | `WebhookModule` | Webhook `/payment`, `/vietqr`, `/momo` với khóa Redis `SET NX EX 60`, replay `24h`, `409` đồng thời, `DEL` khi lỗi upstream. | `POST /api/v1/hub/webhooks/{payment,vietqr,momo}` |
| **FR-HUB-05** | `TelegramBotModule` | Phê duyệt từ xa qua callback `APR:APPROVED|REJECTED:{id}` hoặc `/simulate-approval`, tra cứu `tg:approval:{id}` (7 ngày). | `POST /api/v1/hub/telegram/simulate-approval` |
| **FR-HUB-06** | `TelegramBotModule` | Giảng viên check-in qua `/checkin` hoặc `/simulate-checkin`, nhận danh sách thiết bị bàn giao (`assigned_assets`). | `POST /api/v1/hub/telegram/simulate-checkin` |
| **FR-HUB-07** | `NotificationController` | Nhận cảnh báo AMS và AP **BR-04**, bảo vệ bằng `X-Internal-Api-Key` (`timingSafeEqual`). | `POST /api/v1/hub/notifications/{asset-maintenance,ap-discrepancy}` |
| **FR-HUB-08** | `CommonModule` | Cung cấp `GET /health` (`UP`/`DEGRADED` theo Redis `PING`) và chuẩn hóa mọi lỗi thành Envelope qua `AllExceptionsFilter`. | `GET /health`, `AllExceptionsFilter` |

### 7.2. Non-Functional Requirements (NFR)

| NFR ID | Nhóm | Chỉ tiêu & Ràng buộc |
| :--- | :--- | :--- |
| **NFR-HUB-01** | **Contract & Bảo mật** | `snake_case` JSON, Envelope Pattern, so sánh `X-Internal-Api-Key` bằng `crypto.timingSafeEqual`, không hardcode secret. |
| **NFR-HUB-02** | **Hiệu năng & Tin cậy** | `p95 <= 150ms` cho `POST /api/v1/hub/enrollments` (`HTTP 202`); `0%` duplicate payments; BullMQ `3` retries (`exponential 2000ms`); lock payment tự hết hạn sau `60s`. |
| **NFR-HUB-03** | **Đóng gói Production (`BUG-009`)** | `Dockerfile` multi-stage `node:20-alpine` (`npm run build` -> `npm install --omit=dev`, `CMD ["node", "dist/main"]`) kèm healthcheck `/health` trong `docker-compose.yml`. |
| **NFR-HUB-04** | **Tự trị Kiểm thử** | Tự động bật `MOCK_MODE` khi không có token thật; chạy `node:test` và demo standalone hoàn toàn offline. |

---

## 8. Integration Context (Sibling Services)

| Hệ thống liên kết | Hướng luồng | Endpoint / Cơ chế | Mục đích nghiệp vụ |
| :--- | :--- | :--- | :--- |
| **`odoo-core` (Project 1)** | Hub -> Odoo | `POST /api/v1/erp/oms/enrollments`, `/oms/payments/webhook`, `/bpm/approvals/decision`, `/hrm/instructor-checkin` | Tạo đơn, ghi nhận thanh toán, cập nhật quyết định duyệt nợ, check-in giảng viên |
| **`odoo-core` (Project 1)** | Odoo -> Hub | `POST /api/v1/hub/notifications/asset-maintenance` (`X-Internal-Api-Key`) | Cảnh báo bảo trì định kỳ thiết bị AMS gửi nhóm Kỹ thuật |
| **`ap-reconciliation` (Project 3B — Java)** | Java AP -> Hub | `POST /api/v1/hub/notifications/ap-discrepancy` hoặc `/asset-maintenance` (`X-Internal-Api-Key`) | Cảnh báo sai lệch đối soát 3 chiều PO/GRN/Invoice (**BR-04**) gửi nhóm Kế toán trưởng |
