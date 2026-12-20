# CV Experience #2 — Technical Business Analyst (Omnichannel Integration, Payment Idempotency & Telegram BPM Hub)

> **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`) · **Stack:** TypeScript, NestJS 10, BullMQ 5, Redis 7, Telegraf 4, Docker Multi-Stage

`omnichannel-hub` là lớp đệm bất đồng bộ (**Async Absorption Layer**), bảo vệ lũy đẳng thanh toán (**Payment Idempotency Guard**) và trung tâm điều phối phê duyệt/cảnh báo thời gian thực (**Telegram BPM Hub**) cho hệ sinh thái **STEAM Education ERP**.

---

## 1. Business Problem (Bài toán Nghiệp vụ)

Trong vận hành thực tế của chuỗi đào tạo STEAM đa chi nhánh, luồng tích hợp giữa kênh tuyển sinh, cổng thanh toán và ERP lõi gặp 3 rủi ro lớn:

1. **Flashsale Traffic Bursts (Nghẽn cổ chai khi mở bán):** Lượng truy cập từ Landing Page tăng đột biến trong giờ vàng khiến các request tạo đơn đồng bộ làm quá tải Odoo Core, gây timeout cho phụ huynh hoặc sinh ra đơn trùng lặp khi người dùng bấm gửi lại nhiều lần.
2. **Duplicate Bank Webhook Risk (Rủi ro hạch toán trùng thanh toán):** Cổng thanh toán **VietQR** và **MoMo** tự động retry webhook khi gặp độ trễ mạng. Nếu thiếu cơ chế khóa nguyên tử (atomic lock), một giao dịch học phí có thể bị ghi nhận 2 lần vào công nợ và kích hoạt xuất nhầm hóa đơn điện tử.
3. **Slow Manual Approvals & Siloed Alerts (Độ trễ phê duyệt & cảnh báo vận hành):**
   - Đơn đăng ký vượt hạn mức nợ cho phép (**BR-01: > 5,000,000 VND**) phải chờ Quản lý chi nhánh đăng nhập ERP để duyệt thủ công, làm chậm giữ chỗ lớp học.
   - Giảng viên cần check-in nhanh từ phòng học để kiểm tra thiết bị bàn giao; nhóm Kỹ thuật cần nhận cảnh báo bảo trì AMS và nhóm Kế toán cần nhận ngay cảnh báo sai lệch đối soát 3 chiều (**BR-04**) từ hệ thống AP.

---

## 2. Role & Ownership (BA × DEV × TEST)

| Góc độ sở hữu | Trách nhiệm & Sản phẩm bàn giao (Deliverables) |
| :--- | :--- |
| **Business Analyst (BA)** | Phân tích bài toán Flashsale & rủi ro webhook trùng lặp; định nghĩa quy tắc **BR-01**, **BR-02**, **FR-OMS-04**, **BR-04**; thiết kế chuẩn JSON `snake_case` + Envelope Pattern; đặc tả UX Telegram Bot (`LIVE` & `MOCK_MODE`); lập ma trận truy vết [RTM_HUB.csv](./docs/RTM_HUB.csv) và danh mục mã lỗi [ERROR_CODE_CATALOG.csv](./docs/ERROR_CODE_CATALOG.csv). |
| **Backend Developer (DEV)** | Triển khai NestJS 10 modular architecture (`EnrollmentModule`, `WebhookModule`, `TelegramBotModule`, `CommonModule`); BullMQ `enrollment_queue` (`jobId = idempotency_key`, 3 retries, exponential backoff `2000ms`); Redis `SET NX EX 60` idempotency guard; Telegraf inline approval & `/checkin`; `InternalApiKeyGuard` (`crypto.timingSafeEqual`); nâng cấp multi-stage production [Dockerfile](./Dockerfile) (**BUG-009**) và [docker-compose.yml](./docker-compose.yml). |
| **QA / Test Engineer (TEST)** | Xây dựng bộ test tự động bằng `node:test` kiểm chứng idempotency thanh toán (`TC-015..TC-018`), chống trùng job & cảnh báo `BR-01` (`TC-001..TC-003`, `TC-006`), hồi quy `ValidationPipe` cho Java AP alert (`TC-039` / **BUG-001**), check-in (`TC-048`), bảo mật `X-Internal-Api-Key` (`TC-051`), cùng đặc tả [TEST_CASES_HUB.csv](./docs/TEST_CASES_HUB.csv). |

---

## 3. Core Architecture & Key Mechanisms

```mermaid
flowchart LR
    LP["Landing Page (Flashsale)"] -->|"POST /api/v1/hub/enrollments (HTTP 202)"| EC["EnrollmentController"]
    EC -->|"jobId = idempotency_key"| BQ["BullMQ: enrollment_queue (Redis)"]
    BQ -->|"3 retries / 2000ms backoff"| EP["EnrollmentProcessor"]
    EP -->|"POST /api/v1/erp/oms/enrollments"| ODOO["Odoo Core (Project 1)"]
    EP -->|"BR-01: PENDING_CREDIT_APPROVAL"| TG["TelegramBotService (LIVE / MOCK_MODE)"]

    PG["VietQR / MoMo Webhook"] -->|"POST /api/v1/hub/webhooks/*"| WC["WebhookController"]
    WC -->|"SET NX EX 60 (LOCKED)"| WS["WebhookService (Idempotency Guard)"]
    WS -->|"First-time only"| ODOO

    ODOO -->|"AMS Maintenance Alert"| NC["NotificationController (X-Internal-Api-Key)"]
    AP["Java AP Engine (Project 3B)"] -->|"BR-04 AP Discrepancy"| NC
    NC --> TG
    TG -->|"Inline Approval /checkin"| ODOO
```

### 3.1. BullMQ Async Absorption (`EnrollmentModule`)
- Tiếp nhận `POST /api/v1/hub/enrollments` và trả `HTTP 202` (`ENROLLMENT_QUEUED`) ngay lập tức để giải phóng kết nối cho Landing Page.
- Deduplicate trước khi đẩy queue bằng khóa Redis `enrollment:status:{idempotency_key}` (bỏ qua tạo job mới nếu trạng thái hiện tại `!== 'FAILED'`), đồng thời dùng `jobId = dto.idempotency_key` với `attempts: 3` và `backoff: { type: 'exponential', delay: 2000 }`.
- Khi `OdooClientService` trả về `202` hoặc `PENDING_CREDIT_APPROVAL` (**BR-01**), `EnrollmentProcessor` tự động gửi thông báo kèm inline button tới Quản lý trên Telegram và lưu `telegram_message_id` vào Redis (`TTL 24h`).

### 3.2. Redis `SET NX EX` Payment Idempotency (`WebhookModule`)
- Mọi webhook tới `/api/v1/hub/webhooks/payment`, `/vietqr`, `/momo` đều đi qua khóa nguyên tử:
  1. **Acquire Lock:** `SET idempotency:payment:{key} "LOCKED" NX EX 60`.
  2. **First Request:** Chuyển tiếp sang Odoo (`POST /api/v1/erp/oms/payments/webhook`), lưu JSON Envelope kết quả vào Redis với `TTL 86400s` (24 giờ) và trả `HTTP 200 PAYMENT_RECORDED`.
  3. **Duplicate After Completion:** Đọc JSON Envelope đã cache trong Redis và trả lại `HTTP 200` mà **không gọi lại Odoo**.
  4. **Concurrent In-Flight Request:** Nếu khóa vẫn giữ giá trị `"LOCKED"`, trả `HTTP 409 ERR_PAYMENT_IN_PROGRESS`.
  5. **Upstream Failure:** Giải phóng khóa (`DEL`) để cổng thanh toán có thể retry an toàn.

### 3.3. Telegram Bot BPM (`MOCK_MODE` & `LIVE`)
- **`MOCK_MODE`:** Tự động kích hoạt khi `TELEGRAM_BOT_TOKEN` để trống hoặc bằng `dummy_token`. Bot không gọi ra Telegram API bên ngoài, sinh `telegram_message_id` giả lập (`99401+`), ghi log chi tiết payload/buttons và cho phép kiểm thử E2E qua `/api/v1/hub/telegram/simulate-approval` và `/api/v1/hub/telegram/simulate-checkin`.
- **`LIVE` Mode:** Khởi chạy Telegraf polling, lắng nghe callback `^APR:(APPROVED|REJECTED):(.+)$` (tra cứu context từ `tg:approval:{id}` TTL 7 ngày) và lệnh `/checkin <instructor_code> <classroom_code> <session_code>`.

---

## 4. Integration Context with Sibling Services

`omnichannel-hub` giao tiếp qua REST API (`snake_case` JSON + Envelope Pattern + `X-Internal-Api-Key`) với 2 hệ thống vệ tinh trong hệ sinh thái:

- **With `odoo-core` (Project 1 — Odoo ERP Core):**
  - *Outbound (Hub → Odoo):* `POST /api/v1/erp/oms/enrollments`, `POST /api/v1/erp/oms/payments/webhook`, `POST /api/v1/erp/bpm/approvals/decision`, `POST /api/v1/erp/hrm/instructor-checkin`.
  - *Inbound (Odoo → Hub):* Odoo AMS Cron gọi `POST /api/v1/hub/notifications/asset-maintenance` để gửi cảnh báo bảo trì thiết bị tới nhóm Kỹ thuật.
- **With `ap-reconciliation` (Project 3B — Java AP 3-Way Matching Engine):**
  - *Inbound (Java AP → Hub):* Khi phát hiện sai lệch PO / GRN / Hóa đơn nhà cung cấp (**BR-04**), dịch vụ Java gọi `POST /api/v1/hub/notifications/ap-discrepancy` hoặc `/api/v1/hub/notifications/asset-maintenance` kèm header `X-Internal-Api-Key`. `AssetMaintenanceAlertDto` bảo toàn đầy đủ các trường `message`, `summary`, `reconciliation_id`, `po_number`, `supplier_invoice_number`, `discrepancies` qua `ValidationPipe` (**BUG-001** fix) để định tuyến cảnh báo tới nhóm Kế toán trưởng.

---

## 5. REST Endpoints & Configuration

| Method | Endpoint | Auth | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Kiểm tra trạng thái service & Redis (`UP`/`DEGRADED`) |
| `POST` | `/api/v1/hub/enrollments` | Public | Đưa đơn đăng ký khóa học vào BullMQ `enrollment_queue` (`HTTP 202`) |
| `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | Public | Tra cứu trạng thái đơn đăng ký từ Redis |
| `POST` | `/api/v1/hub/webhooks/payment` | Public | Webhook thanh toán tổng quát với Redis Idempotency Guard (`HTTP 200`) |
| `POST` | `/api/v1/hub/webhooks/vietqr` | Public | Webhook VietQR (`HTTP 200`) |
| `POST` | `/api/v1/hub/webhooks/momo` | Public | Webhook MoMo (`HTTP 200`) |
| `POST` | `/api/v1/hub/notifications/asset-maintenance` | `X-Internal-Api-Key` | Nhận cảnh báo bảo trì AMS hoặc sai lệch đối soát AP |
| `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `X-Internal-Api-Key` | Endpoint chuyên biệt cho cảnh báo sai lệch đối soát 3 chiều AP |
| `POST` | `/api/v1/hub/telegram/simulate-approval` | Test/Mock | Giả lập Quản lý bấm `[Phê duyệt]` / `[Từ chối]` trên Telegram |
| `POST` | `/api/v1/hub/telegram/simulate-checkin` | Test/Mock | Giả lập Giảng viên gõ `/checkin` trên Telegram |

Tham khảo danh sách đầy đủ các biến môi trường tại [.env.example](./.env.example). Tuyệt đối không commit file `.env` hoặc hardcode secret trong mã nguồn.

---

## 6. Standalone Quick Start

### 6.1. Chạy độc lập bằng Docker Compose (`MOCK_MODE` + Redis 7)

File [docker-compose.yml](./docker-compose.yml) dựng sẵn `redis:7-alpine` và `omnichannel-hub` chạy bản production build từ multi-stage [Dockerfile](./Dockerfile) (`CMD ["node", "dist/main"]`):

```powershell
Copy-Item .env.example .env
docker compose up --build -d
docker compose ps
```

Kiểm tra healthcheck của service:

```powershell
Invoke-RestMethod -Uri "http://localhost:3000/health"
```

### 6.2. Chạy Local với Node.js (Windows PowerShell)

```powershell
npm install
npm run build
npm run start:prod
```

*(Hoặc `npm run start:dev` khi phát triển tính năng mới; yêu cầu Redis 7 đang chạy tại `REDIS_HOST:REDIS_PORT`).*

---

## 7. Automated Tests & Verification

Bộ test sử dụng `node:test` (`tsconfig.test.json`) để kiểm thử độc lập các luồng cốt lõi mà không cần Redis hay Odoo đang bật:

```powershell
npm run build
npm test
```

Phạm vi kiểm thử hiện có:
- [test/webhook.service.spec.ts](./test/webhook.service.spec.ts): `TC-015`, `TC-016`, `TC-017`, `TC-018` + validation trường `gateway`.
- [test/enrollment.spec.ts](./test/enrollment.spec.ts): `TC-001`, `TC-002`, `TC-003`, `TC-006` + lưu trạng thái `FAILED` khi hết retry.
- [test/telegram-bot.service.spec.ts](./test/telegram-bot.service.spec.ts): `MOCK_MODE` activation, `TC-039` (**BUG-001** regression cho `ValidationPipe`), `TC-048` (`/checkin`).
- [test/internal-api-key.guard.spec.ts](./test/internal-api-key.guard.spec.ts): `TC-051` (từ chối thiếu/sai key, cho phép key hợp lệ).

---

## 8. Tài liệu BA & QA nội bộ (`docs/`)

- [Business Requirements Document (BRD)](./docs/BRD_OMNICHANNEL.md)
- [User Stories & Acceptance Criteria (Gherkin)](./docs/USER_STORIES_AND_AC.md)
- [Standalone API Contract (10 Endpoints & E2E Commands)](./docs/API_CONTRACT_HUB.md)
- [Webhook, API Envelope & Telegram Bot UX Spec](./docs/WEBHOOK_AND_BOT_UX_SPEC.md)
- [Integration Sequence Diagrams](./docs/INTEGRATION_FLOW.md)
- [Requirements Traceability Matrix (RTM)](./docs/RTM_HUB.csv)
- [QA Test Cases Catalog](./docs/TEST_CASES_HUB.csv)
- [Defect Log (BA × DEV × TEST)](./docs/DEFECT_LOG_HUB.csv)
- [Error & Status Code Catalog](./docs/ERROR_CODE_CATALOG.csv)
- [UAT Sign-Off & Technical BA Interview Defense](./docs/UAT_SIGNOFF_AND_INTERVIEW_DEFENSE.md)
- CI Pipeline: [GitHub Actions Workflow](./.github/workflows/ci.yml) (`npm ci`, `npm run build`, `npm test` trên `ubuntu-latest` / Node 20)
