# 06 — UAT Sign-Off, Defect Log, Interactive Demo Script & Interview Defense

> **[BA ↔ DEV ↔ TEST]** · **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`) · **Baseline:** `v1.0.0` · **Overall Verdict:** **CONDITIONALLY APPROVED FOR STAGING**

- **Cross-References:** [01_BRD_AND_PROCESS_FLOW.md](./01_BRD_AND_PROCESS_FLOW.md) · [02_USER_STORIES_AND_AC.md](./02_USER_STORIES_AND_AC.md) · [03_API_DATA_AND_ERROR_SPEC.md](./03_API_DATA_AND_ERROR_SPEC.md) · [04_RTM.csv](./04_RTM.csv) · [05_TEST_CASES.csv](./05_TEST_CASES.csv)

---

## 1. Consolidated Defect Log (`BUG-HUB-01` .. `BUG-HUB-05`)

| Defect ID | Alias | Severity | Module | Tóm tắt lỗi & Root Cause | Giải pháp & Kiểm chứng (`TC-*`) | Status |
| :--- | :--- | :---: | :--- | :--- | :--- | :---: |
| **BUG-HUB-01** | `BUG-001` | High | Notification / DTO | `ValidationPipe({ whitelist: true })` âm thầm lột bỏ `message` và `summary` từ cảnh báo sai lệch AP của Java do `AssetMaintenanceAlertDto` chỉ khai báo trường AMS. | Bổ sung decorator `@IsOptional()` cho `summary`, `message`, `reconciliation_id`, `po_number`, `supplier_invoice_number`, `vendor_name`, `severity`, `discrepancies`; cập nhật `formatApDiscrepancyMessage` đọc `dto.summary \|\| dto.message`. (`TC-039`) | **Closed** |
| **BUG-HUB-02** | `BUG-009` | Medium | Docker / Runtime | `Dockerfile` single-stage chạy `npm run start:dev` (watch mode) trong container runtime, phình image và lệch artifact production. | Chuyển sang multi-stage `node:20-alpine` (`builder`: `npm run build` -> `production`: `npm install --omit=dev`, `CMD ["node", "dist/main"]`) + healthcheck `/health` trong `docker-compose.yml`. (`TC-HUB-009`) | **Closed** |
| **BUG-HUB-03** | — | Critical | WebhookService / Redis | Khi Odoo Core timeout/lỗi `5xx`, khóa `LOCKED` (`SET NX EX 60`) không được giải phóng, làm gateway retry hợp lệ bị chặn `HTTP 409` suốt `60s`. | Bọc `forwardPaymentWebhook` trong `try/catch`, gọi `redisService.releaseLock(redisKey)` (`DEL`) trước khi rethrow lỗi. (`TC-018`) | **Closed** |
| **BUG-HUB-04** | — | High | InternalApiKeyGuard | So sánh chuỗi thông thường (`===`) cho `X-Internal-Api-Key` tiềm ẩn rủi ro timing side-channel và thiếu guard fail-closed khi env secret rỗng. | Áp dụng kiểm tra độ dài `Buffer` + `crypto.timingSafeEqual` trong `matchesAnySecret`; ném `401 ERR_SERVICE_SECRET_NOT_CONFIGURED` nếu env rỗng. (`TC-051`) | **Closed** |
| **BUG-HUB-05** | — | Medium | TelegramBotService | Ứng dụng crash hoặc cố mở Telegraf polling ra Internet khi `TELEGRAM_BOT_TOKEN` rỗng hoặc `dummy_token` ở môi trường offline/CI. | Tự bật `MOCK_MODE` (không launch polling, fallback an toàn khi lỗi mạng, sinh `telegram_message_id` `99401+`, mở `/telegram/simulate-*`). (`TC-HUB-010`) | **Closed** |

---

## 2. Step-by-Step Interactive Demo Script (`npm run demo`)

Bản demo độc lập (`demo/run-demo.js` + `demo/index.html`) chạy hoàn toàn bằng **Node.js 20 stdlib** (không cần Redis, Odoo hay Telegram thật) và mô phỏng trung thực toàn bộ **10 REST contract endpoints** của NestJS hub.

### Bước 1 — Khởi động Demo
```powershell
npm run demo
# Mo trinh duyet tai: http://localhost:3000
```

### Bước 2 — Tab 1: Flashsale BullMQ Burst & Queue Monitor
1. Nhấn **Send Enrollment** (mặc định nợ `5,500,000 VND > 5,000,000 VND`) -> nhận ngay `HTTP 202 ENROLLMENT_QUEUED` (`status: QUEUED`).
2. Quan sát job chuyển sang `PENDING_APPROVAL` và tự động đẩy 1 thẻ duyệt **BR-01** sang Tab 3 (Telegram Inbox).
3. Nhấn **Trigger 5x Burst + 1 Duplicate** -> quan sát `5` job duy nhất được xử lý (`CONFIRMED` & `PENDING_APPROVAL`) và `1` request trùng bị chặn dedup ngay tại `enrollment:status:{key}`.

### Bước 3 — Tab 2: VietQR/MoMo Idempotency Guard & Live Redis Keys
1. Nhấn **Send VietQR Webhook** -> `HTTP 200 PAYMENT_RECORDED`, `Odoo Payment Calls = 1`, Redis lưu JSON kết quả `TTL 86400s`.
2. Nhấn **Replay Duplicate** -> `HTTP 200 PAYMENT_RECORDED` từ cache, **`Odoo Payment Calls` vẫn bằng `1`**, `Duplicate Replays = 1`.
3. Nhấn **Simulate In-Flight Lock (`LOCKED`)** rồi gửi webhook -> nhận **`HTTP 409 ERR_PAYMENT_IN_PROGRESS`**.
4. Bật **Simulate Upstream Failure (502)**, gửi key mới -> nhận `HTTP 502 ERR_ODOO_UNAVAILABLE` và khóa Redis bị **`DEL`** ngay; tắt flag rồi gửi lại cùng key -> thành công `HTTP 200 PAYMENT_RECORDED`!

### Bước 4 — Tab 3: Telegram Bot Live Inbox (`MOCK_MODE`) & `/checkin`
1. Xem thẻ **BR-01** vừa đẩy từ Tab 1 -> bấm **`[✅ Phê duyệt]`** (gọi `POST /api/v1/hub/telegram/simulate-approval`) -> trạng thái đơn chuyển `CONFIRMED`.
2. Chạy form `/checkin` (`EMP-GV-012`, `CLS-HN01-T7CN`, `SES-20261212-01`) -> nhận `HTTP 200 CHECKIN_RECORDED` cùng danh sách thiết bị `assigned_assets`.

### Bước 5 — Tab 4: Internal Alerts (`X-Internal-Api-Key`) & JSON Envelope Inspector
1. Chọn **Wrong API Key** rồi gửi **AP Discrepancy Alert** -> nhận **`HTTP 401 ERR_UNAUTHORIZED`**.
2. Chọn **Valid Demo Key (`demo_internal_secret_2026`)** rồi gửi **AP Discrepancy Alert (`/ap-discrepancy` hoặc `/asset-maintenance`)** và **AMS Maintenance Alert** -> nhận `HTTP 200 NOTIFICATION_DISPATCHED`, xem trực tiếp tin nhắn định tuyến đúng nhóm (Kế toán vs Kỹ thuật) và log JSON Envelope sống.

---

## 3. UAT Summary & Sign-Off Table

| Test Suite | Số lượng Test | Phạm vi | Kết quả |
| :--- | :---: | :--- | :---: |
| `test/webhook.service.spec.ts` | `4` | `TC-015..TC-018`, `TC-HUB-005` | **PASS (4/4)** |
| `test/enrollment.spec.ts` | `3` | `TC-001..TC-003`, `TC-006`, `TC-HUB-004` | **PASS (3/3)** |
| `test/telegram-bot.service.spec.ts` | `3` | `TC-HUB-010`, `TC-039` (`BUG-001`), `TC-048` | **PASS (3/3)** |
| `test/internal-api-key.guard.spec.ts` | `3` | `TC-051` (`timingSafeEqual`) | **PASS (3/3)** |
| `demo/demo.spec.js` | `6` | `TC-DEMO-01..TC-DEMO-06` (full 10-endpoint demo E2E) | **PASS (6/6)** |
| **Tổng cộng (`npm test`)** | **`19`** | **`nest build` + `tsc -p tsconfig.test.json` + `node --test`** | **PASS (19/19)** |

| Vai trò | Xác nhận | Kết quả | Ngày |
| :--- | :--- | :--- | :--- |
| **Business Analyst** | 8 User Stories, Gherkin AC, `04_RTM.csv`, quy tắc `BR-01`, `BR-02`, `FR-OMS-04`, `BR-04` | Approved for Staging | `2026-12-21` |
| **Backend DEV (NestJS)** | 10 REST endpoints, Redis TTLs, `InternalApiKeyGuard`, multi-stage `Dockerfile` | Approved for Staging | `2026-12-21` |
| **QA / Test Engineer** | 19/19 automated tests `PASS` (13 unit + 6 demo E2E), 5 defects `Closed` | Approved for Staging | `2026-12-21` |
| **Tech Lead / DevOps** | Điều kiện thoát Staging: đóng `RISK-02`, `RISK-03`, `RISK-06` & benchmark k6 | Conditional Sign-Off | `2026-12-21` |

---

## 4. Honest Residual Risks (Grounded in Source Code)

| Risk ID | Severity | Rủi ro tồn đọng thực tế | Hướng xử lý trước Production |
| :--- | :---: | :--- | :--- |
| **RISK-01** | Medium | `NotificationController.dispatchApDiscrepancyAlert` (`src/telegram-bot/notification.controller.ts`) hiện ánh xạ `summary: dto.summary` sang `AssetMaintenanceAlertDto` nhưng **chưa forward `message: dto.message`**. Trong khi đó `/notifications/asset-maintenance` giữ đủ cả `summary` lẫn `message`. | Bổ sung `message: dto.message` trong `dispatchApDiscrepancyAlert` ở sprint kế tiếp; tạm thời caller trên `/ap-discrepancy` truyền `summary` hoặc gọi `/asset-maintenance`. |
| **RISK-02** | High | Hai endpoint `/api/v1/hub/telegram/simulate-approval` và `/simulate-checkin` chưa gắn auth guard. | Chặn qua API Gateway/NGINX hoặc tắt khi `NODE_ENV === 'production'`. |
| **RISK-03** | Medium | Đang vận hành `MOCK_MODE` (`TELEGRAM_BOT_TOKEN=dummy_token`) trên môi trường standalone. | Cấp Bot Token thật & chat ID nhóm Quản lý/Kỹ thuật trên Staging. |
| **RISK-04** | Low | `Dockerfile` dùng `npm install` thay vì `npm ci` dù đã có `package-lock.json`. | Đổi sang `npm ci` để khóa chặt build reproducibility. |
| **RISK-05** | Medium | Chỉ tiêu `p95 <= 150ms` chưa benchmark tải burst thực tế bằng k6 trên Redis 7 + Odoo Core. | Chạy bài test k6 Flashsale (500–1000 VUs) trên Staging. |
| **RISK-06** | Medium | Webhook công khai `/vietqr` và `/momo` chưa verify chữ ký HMAC riêng của cổng thanh toán. | Bổ sung adapter HMAC signature verification trước khi bật nhận tiền thật. |

---

## 5. 5 Crisp STAR Interview Defense Bullets (Grounded in Actual TS Files)

1. **Atomic Payment Idempotency (`src/webhook/webhook.service.ts` + `src/common/redis/redis.service.ts`):**
   - **S/T:** VietQR và MoMo tự retry webhook gây nguy cơ TOCTOU race condition nếu tách `GET` và `SET`. **A:** Dùng lệnh nguyên tử duy nhất `SET idempotency:payment:{key} "LOCKED" NX EX 60`, replay cache JSON `86400s` khi đã hoàn tất, trả `HTTP 409 ERR_PAYMENT_IN_PROGRESS` nếu đang `LOCKED`, và gọi `DEL` trong `catch` (**BUG-HUB-03**) để retry an toàn sau lỗi Odoo. **R:** `0%` duplicate payments (`TC-015..TC-018`, `TC-DEMO-03`).
2. **Flashsale Async Absorption & 2-Layer Dedup (`src/enrollment/enrollment.controller.ts` + `src/enrollment/enrollment.processor.ts`):**
   - **S/T:** Lưu lượng Flashsale dễ gây `HTTP 504` khi gọi Odoo Core đồng bộ (`15000ms` timeout). **A:** Kiểm tra cache `enrollment:status:{key}` (`!== 'FAILED'`) rồi đẩy BullMQ `enrollment_queue` với `jobId = dto.idempotency_key`, `attempts: 3`, exponential backoff `2000ms`, trả `HTTP 202` ngay lập tức; `EnrollmentProcessor` ghi `FAILED` ở lần thử cuối và tự đẩy thẻ duyệt **BR-01** khi gặp `PENDING_CREDIT_APPROVAL`. **R:** Không mất đơn, không double-enqueue (`TC-001..TC-003`, `TC-006`, `TC-HUB-004`).
3. **Cross-Language DTO Contract Fix (`src/main.ts` + `src/telegram-bot/dto/notification.dto.ts` + `src/telegram-bot/notification.controller.ts`):**
   - **S/T:** Dịch vụ Java AP gửi trường `message` nhưng NestJS `ValidationPipe({ whitelist: true })` âm thầm xóa mất (**BUG-HUB-01 / `BUG-001`**). **A:** Bổ sung decorator `@IsOptional()` cho `summary`, `message` và các trường AP trên `AssetMaintenanceAlertDto`, cập nhật `formatApDiscrepancyMessage` đọc `dto.summary || dto.message`, khóa hồi quy bằng `ValidationPipe` thật trong `test/telegram-bot.service.spec.ts` — đồng thời trung thực ghi nhận `RISK-01` về việc `/ap-discrepancy` chưa map `dto.message`. **R:** Đảm bảo cảnh báo **BR-04** không mất nội dung sai lệch (`TC-039`).
4. **Resilient Telegram HITL Context & `MOCK_MODE` (`src/telegram-bot/telegram-bot.service.ts`):**
   - **S/T:** Inline callback Telegram bị giới hạn 64 bytes và CI/local không có token thật (**BUG-HUB-05**). **A:** Giữ callback gọn `APR:APPROVED|REJECTED:{id}`, lưu `StoredApprovalContext` vào `tg:approval:{id}` (`TTL 604800s` — 7 ngày); tự bật `MOCK_MODE` khi `TELEGRAM_BOT_TOKEN` rỗng hoặc `'dummy_token'`, sinh ID `99401+` và cung cấp `/simulate-approval` + `/simulate-checkin`. **R:** Duyệt nợ bền bỉ và chạy `100%` test offline/CI (`TC-HUB-010`, `TC-048`).
5. **Constant-Time Service Auth & Production Container Hardening (`src/common/guards/internal-api-key.guard.ts` + `Dockerfile`):**
   - **S/T:** Bảo vệ `/notifications/*` chống timing attack (**BUG-HUB-04**) và loại bỏ `start:dev` khỏi runtime container (**BUG-HUB-02 / `BUG-009`**). **A:** So sánh `X-Internal-Api-Key` bằng `Buffer` + `crypto.timingSafeEqual` kèm fail-closed `401 ERR_SERVICE_SECRET_NOT_CONFIGURED`; tách `Dockerfile` 2 tầng `node:20-alpine` chạy `CMD ["node", "dist/main"]` với healthcheck `/health`. **R:** Bảo mật service-to-service và build production chuẩn (`TC-051`, `TC-HUB-009`).
