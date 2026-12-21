# CV Experience #2 — Technical Business Analyst (Omnichannel Integration, Payment Idempotency & Telegram BPM Hub)

> **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`) · **Stack:** TypeScript, NestJS 10, BullMQ 5, Redis 7, Telegraf 4, Docker Multi-Stage

`omnichannel-hub` là lớp đệm bất đồng bộ (**Async Absorption Layer**), bảo vệ lũy đẳng thanh toán (**Payment Idempotency Guard**) và trung tâm điều phối phê duyệt/cảnh báo thời gian thực (**Telegram BPM Hub**) cho hệ sinh thái **STEAM Education ERP**.

---

## 1. Run Standalone Live Demo (Zero Dependencies — No Redis / Odoo Required)

Chạy ngay bảng điều khiển tương tác đầy đủ **10 REST endpoints** bằng **Node.js 20 stdlib thuần** (không cần Redis, Odoo hay Telegram Token thật):

```powershell
npm run demo
# Mở trình duyệt tại: http://localhost:3000
```

Demo cung cấp **4 tab tương tác trực tiếp** (`demo/run-demo.js` + `demo/index.html`):
1. **Flashsale BullMQ Burst & Queue Monitor:** gửi đơn đăng ký (`HTTP 202`), bắn 5x Burst + 1 duplicate dedup, theo dõi chuyển trạng thái `QUEUED` -> `CONFIRMED` / `PENDING_APPROVAL` (**BR-01 `> 5,000,000 VND`**).
2. **VietQR/MoMo Idempotency Guard & Live Redis Keys:** kiểm chứng `SET NX EX 60`, replay `200` từ cache `24h` (`0` Odoo call), giả lập khóa đồng thời `409 ERR_PAYMENT_IN_PROGRESS`, bật lỗi upstream `502` xác minh **`DEL` nhả khóa** để retry thành công.
3. **Telegram Bot Live Inbox (`MOCK_MODE`) & `/checkin`:** bấm trực tiếp nút inline `[✅ Phê duyệt]` / `[❌ Từ chối]` trên thẻ **BR-01** và gửi lệnh `/checkin` của giảng viên.
4. **Internal Alerts (`X-Internal-Api-Key`) & JSON Envelope Inspector:** kiểm chứng `401` vs `200` cho cảnh báo AMS & Java AP **BR-04** (`demo_internal_secret_2026`), kèm log JSON Envelope sống.

---

## 2. Business Problem & Role Ownership (`BA × DEV × TEST`)

Trong vận hành chuỗi đào tạo STEAM đa chi nhánh, `omnichannel-hub` giải quyết 3 rủi ro cốt lõi:
1. **Flashsale Traffic Bursts:** Hấp thụ lưu lượng đăng ký đột biến qua BullMQ `enrollment_queue` (`HTTP 202`), tránh timeout và đơn trùng lặp trên Odoo Core.
2. **Duplicate Bank Webhook Risk:** Chặn retry trùng từ **VietQR / MoMo** bằng Redis atomic `SET NX EX 60`, giữ tỷ lệ hạch toán trùng thanh toán bằng **`0%`**.
3. **Slow Manual Approvals & Siloed Alerts:** Đẩy thẻ phê duyệt công nợ **BR-01 (`> 5,000,000 VND`)** lên Telegram, hỗ trợ giảng viên `/checkin`, và định tuyến cảnh báo bảo trì **AMS** / sai lệch đối soát 3 chiều **AP (`BR-04`)** đúng nhóm phụ trách.

| Góc độ sở hữu | Sản phẩm bàn giao (Deliverables) |
| :--- | :--- |
| **Business Analyst (BA)** | [01_BRD_AND_PROCESS_FLOW.md](./docs/01_BRD_AND_PROCESS_FLOW.md) (`BR-01`, `BR-02`, `FR-OMS-04`, `BR-04`, As-Is/To-Be Mermaid), [02_USER_STORIES_AND_AC.md](./docs/02_USER_STORIES_AND_AC.md) (8 INVEST + Gherkin AC + Telegram UX), [04_RTM.csv](./docs/04_RTM.csv). |
| **Backend Developer (DEV)** | NestJS 10 modular architecture, BullMQ `enrollment_queue` (`jobId = idempotency_key`, 3 retries, exp backoff `2000ms`), Redis `SET NX EX 60` idempotency guard, `InternalApiKeyGuard` (`crypto.timingSafeEqual`), multi-stage [Dockerfile](./Dockerfile) (**BUG-009**), [03_API_DATA_AND_ERROR_SPEC.md](./docs/03_API_DATA_AND_ERROR_SPEC.md). |
| **QA / Test Engineer (TEST)** | Bộ kiểm thử tự động `19/19` (`13` unit + `6` demo E2E qua `npm test`), [05_TEST_CASES.csv](./docs/05_TEST_CASES.csv) và [06_UAT_AND_DEFECT_LOG.md](./docs/06_UAT_AND_DEFECT_LOG.md) (`BUG-HUB-01..05`, Demo Script, UAT Sign-off & 5 STAR Answers). |

---

## 3. Core Architecture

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

---

## 4. REST Endpoints (10 Contract Endpoints)

| Method | Endpoint | Auth | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Kiểm tra service & Redis (`UP`/`DEGRADED`) |
| `POST` | `/api/v1/hub/enrollments` | Public | Đưa đơn đăng ký vào BullMQ `enrollment_queue` (`HTTP 202`) |
| `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | Public | Tra cứu trạng thái đơn đăng ký từ Redis (`404` nếu không có) |
| `POST` | `/api/v1/hub/webhooks/payment` | Public | Webhook tổng quát (bắt buộc `gateway`) với Redis Idempotency Guard |
| `POST` | `/api/v1/hub/webhooks/vietqr` | Public | Webhook VietQR (`HTTP 200` / `409` / `502` unlock) |
| `POST` | `/api/v1/hub/webhooks/momo` | Public | Webhook MoMo (`HTTP 200` / `409` / `502` unlock) |
| `POST` | `/api/v1/hub/notifications/asset-maintenance` | `X-Internal-Api-Key` | Nhận cảnh báo bảo trì AMS hoặc AP (`message` & `summary` được giữ nguyên) |
| `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `X-Internal-Api-Key` | Endpoint chuyên biệt cảnh báo sai lệch đối soát 3 chiều AP (`BR-04`) |
| `POST` | `/api/v1/hub/telegram/simulate-approval` | Test/Mock | Giả lập Quản lý bấm `[Phê duyệt]` / `[Từ chối]` trên Telegram |
| `POST` | `/api/v1/hub/telegram/simulate-checkin` | Test/Mock | Giả lập Giảng viên gõ `/checkin` trên Telegram |

Tham khảo biến môi trường tại [.env.example](./.env.example).

---

## 5. Run Docker Compose / Local NestJS & Automated Tests

### 5.1. Docker Compose (`MOCK_MODE` + Redis 7)

```powershell
Copy-Item .env.example .env
docker compose up --build -d
Invoke-RestMethod -Uri "http://localhost:3000/health"
```

### 5.2. Build & Run Full Automated Test Suite (`19/19`)

```powershell
npm run build
npm test
```

Phạm vi kiểm thử:
- [test/webhook.service.spec.ts](./test/webhook.service.spec.ts): `TC-015..TC-018`, `TC-HUB-005` (`4` tests).
- [test/enrollment.spec.ts](./test/enrollment.spec.ts): `TC-001..TC-003`, `TC-006`, `TC-HUB-004` (`3` tests).
- [test/telegram-bot.service.spec.ts](./test/telegram-bot.service.spec.ts): `TC-HUB-010`, `TC-039` (**BUG-001**), `TC-048` (`3` tests).
- [test/internal-api-key.guard.spec.ts](./test/internal-api-key.guard.spec.ts): `TC-051` (`3` tests).
- [demo/demo.spec.js](./demo/demo.spec.js): `TC-DEMO-01..TC-DEMO-06` (`6` tests — full zero-dependency demo E2E).

---

## 6. Clean BA / DEV / TEST Documentation Index (`docs/` — 6 Files)

| # | File | Owner View | Nội dung |
| :--- | :--- | :--- | :--- |
| 01 | [01_BRD_AND_PROCESS_FLOW.md](./docs/01_BRD_AND_PROCESS_FLOW.md) | `[BA hay viết]` | Business Problem, KPIs, Scope, RACI, As-Is/To-Be Mermaid, `BR-01..BR-05`, NFRs |
| 02 | [02_USER_STORIES_AND_AC.md](./docs/02_USER_STORIES_AND_AC.md) | `[BA hay viết]` | 8 INVEST User Stories, Gherkin AC, Telegram Bot UX & Inline Keyboard Spec |
| 03 | [03_API_DATA_AND_ERROR_SPEC.md](./docs/03_API_DATA_AND_ERROR_SPEC.md) | `[DEV cần BA viết]` | 10 REST Endpoints, `InternalApiKeyGuard`, Redis/BullMQ Schema, Sequence Diagrams, Error Catalog, `curl`/PowerShell |
| 04 | [04_RTM.csv](./docs/04_RTM.csv) | `[BA ↔ TEST]` | Requirements Traceability Matrix (`FR/BR/NFR` -> Module/Endpoint -> `TC-*`) |
| 05 | [05_TEST_CASES.csv](./docs/05_TEST_CASES.csv) | `[TEST cần BA viết]` | 24 Functional, Concurrency, DTO Regression, Security & Demo E2E Test Cases (RFC 4180) |
| 06 | [06_UAT_AND_DEFECT_LOG.md](./docs/06_UAT_AND_DEFECT_LOG.md) | `[BA ↔ DEV ↔ TEST]` | Defect Log (`BUG-HUB-01..05`), Interactive Demo Script, UAT Sign-off, Residual Risks & 5 STAR Answers |

- CI Pipeline: [GitHub Actions Workflow](./.github/workflows/ci.yml) (`npm ci`, `npm run build`, `npm test` trên Node 20)
