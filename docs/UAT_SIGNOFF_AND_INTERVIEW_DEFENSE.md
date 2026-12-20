# UAT Sign-Off Report & Technical BA Interview Defense — `omnichannel-hub`

- **Service:** `omnichannel-hub` (`project-2-omnichannel-hub`)
- **Release Baseline:** `v1.0.0` (TypeScript / NestJS 10 / BullMQ 5 / Redis 7 / Telegraf 4 / Docker Multi-Stage)
- **Date:** `2026-12-20`
- **Overall UAT Recommendation:** **CONDITIONALLY APPROVED FOR STAGING** (13/13 unit tests `PASS`; chờ cấu hình credentials `LIVE` và k6 load test trên Staging trước khi lên Production)
- **Tài liệu liên quan:** [USER_STORIES_AND_AC.md](./USER_STORIES_AND_AC.md) · [API_CONTRACT_HUB.md](./API_CONTRACT_HUB.md) · [DEFECT_LOG_HUB.csv](./DEFECT_LOG_HUB.csv) · [TEST_CASES_HUB.csv](./TEST_CASES_HUB.csv) · [RTM_HUB.csv](./RTM_HUB.csv)

---

## PART A — UAT Sign-Off Report

### 1. Executive Test Summary (`13/13` Automated Tests Passing)

| Test Suite (`node:test`) | Số lượng Test | Phạm vi `TC-*` & Quy tắc | Kết quả |
| :--- | :---: | :--- | :---: |
| `test/webhook.service.spec.ts` | `4` | `TC-015`, `TC-016`, `TC-017`, `TC-018` + validation thiếu `gateway` (`FR-OMS-04`) | **PASS (4/4)** |
| `test/enrollment.spec.ts` | `3` | `TC-001`, `TC-002`, `TC-003`, `TC-006` + lưu `FAILED` ở lần retry cuối (`BR-01`, `BR-02`) | **PASS (3/3)** |
| `test/telegram-bot.service.spec.ts` | `3` | `MOCK_MODE` (`TC-HUB-010`), `TC-039` (regression `BUG-001`), `TC-048` (`/checkin`) | **PASS (3/3)** |
| `test/internal-api-key.guard.spec.ts` | `3` | `TC-051` (từ chối thiếu key, từ chối sai key, cho phép key hợp lệ) | **PASS (3/3)** |
| **Tổng cộng (`npm test`)** | **`13`** | **TypeScript compile (`nest build` exit `0`, `tsc -p tsconfig.test.json`)** | **PASS (13/13)** |

*(Ngoài 13 unit test tự động, 3 kịch bản E2E `TC-HUB-006..008` ở trạng thái `Ready` và 1 kiểm tra đóng gói Docker `TC-HUB-009` ở trạng thái `Verified` theo [TEST_CASES_HUB.csv](./TEST_CASES_HUB.csv)).*

### 2. NFR Targets & Verification Status

| NFR ID | Chỉ tiêu mục tiêu | Cơ chế triển khai thực tế | Trạng thái UAT |
| :--- | :--- | :--- | :--- |
| **NFR-PERF-01** | **Flashsale Absorption:** `p95 <= 150ms` tại `POST /api/v1/hub/enrollments` (`HTTP 202`) | Controller chỉ đọc Redis `enrollment:status:{key}` và `queue.add(...)` rồi trả `202 ENROLLMENT_QUEUED` ngay; tách hoàn toàn độ trễ Odoo Core (`15000ms` timeout) sang worker BullMQ. | Design Verified (cần đo k6 trên Staging) |
| **NFR-REL-01** | **Zero Duplicate Payments:** `0%` hạch toán trùng thanh toán từ VietQR/MoMo | Khóa nguyên tử `SET idempotency:payment:{key} "LOCKED" NX EX 60`, replay cache `24h` (`86400s`), trả `409 ERR_PAYMENT_IN_PROGRESS` khi xung đột, `DEL` khóa khi Odoo lỗi. | **Verified** (`TC-015..TC-018`) |
| **NFR-REL-02** | **Queue Resilience:** Tự động retry khi Odoo chập chờn | BullMQ `attempts: 3`, `backoff: { type: 'exponential', delay: 2000 }`, `removeOnComplete: 1000`, `removeOnFail: 1000`; lưu `FAILED` ở lần thử cuối. | **Verified** (`TC-001`, `TC-HUB-004`) |
| **NFR-SEC-01** | **Constant-Time Auth & No Hardcoded Secret** | `InternalApiKeyGuard` dùng `crypto.timingSafeEqual`; đọc `INTERNAL_SERVICE_SECRET` / `ODOO_API_KEY` từ env; báo `401 ERR_SERVICE_SECRET_NOT_CONFIGURED` nếu chưa cấu hình. | **Verified** (`TC-051`) |
| **NFR-OPS-01** | **Production Container Hygiene (`BUG-009`)** | Multi-stage `Dockerfile` (`node:20-alpine`, `npm run build` -> `npm install --omit=dev`, `CMD ["node", "dist/main"]`) + healthcheck `/health` trong `docker-compose.yml`. | **Verified** (`TC-HUB-009`) |
| **NFR-QA-01** | **Offline Testability** | Tự động bật `MOCK_MODE` khi `TELEGRAM_BOT_TOKEN` rỗng hoặc `dummy_token`; CI workflow chạy `npm ci`, `npm run build`, `npm test` trên GitHub Actions. | **Verified** (`TC-HUB-010`) |

### 3. Residual Risks & Staging Action Items

| Risk ID | Mức độ | Mô tả rủi ro tồn đọng (grounded in source) | Hành động giảm thiểu trước Production |
| :--- | :---: | :--- | :--- |
| **RISK-01** | Medium | `NotificationController.dispatchApDiscrepancyAlert` ánh xạ `summary: dto.summary` sang `AssetMaintenanceAlertDto` nhưng chưa map `message: dto.message`. | Caller trên `/ap-discrepancy` truyền trường `summary` (hoặc gọi `/asset-maintenance`); lên lịch bổ sung dòng `message: dto.message` ở sprint kế tiếp. |
| **RISK-02** | High | Hai endpoint mô phỏng `/api/v1/hub/telegram/simulate-approval` và `/simulate-checkin` hiện không gắn guard xác thực. | Chặn qua API Gateway/NGINX hoặc giới hạn theo biến môi trường (`NODE_ENV !== 'production'`) trước khi mở mạng công khai. |
| **RISK-03** | Medium | Hệ thống đang chạy `MOCK_MODE` với `TELEGRAM_BOT_TOKEN=dummy_token` trên bản demo/standalone. | Cấp phát Bot Token thật, `TELEGRAM_MANAGER_CHAT_ID`, `TELEGRAM_TECH_CHAT_ID` và verify webhook/polling trên Staging. |
| **RISK-04** | Low | `Dockerfile` hiện dùng `npm install` thay vì `npm ci` dù `package-lock.json` đã tồn tại (lockfile v3). | Đổi sang `npm ci` ở bản build hardening để khóa chặt phiên bản phụ thuộc. |
| **RISK-05** | Medium | Chỉ tiêu `p95 <= 150ms` chưa được đo bằng traffic burst thực tế với Redis 7 + Odoo Core. | Chạy bài test k6 Flashsale (500–1000 VUs) trên môi trường Staging và lưu báo cáo benchmark. |
| **RISK-06** | Medium | Webhook thanh toán công khai chưa có chữ ký HMAC riêng của từng cổng (VietQR/MoMo signature). | Bổ sung adapter verify HMAC signature của từng gateway trước khi bật nhận tiền thật. |

### 4. Sign-Off Table

| Vai trò | Trách nhiệm xác nhận | Kết quả | Ngày ký |
| :--- | :--- | :--- | :--- |
| **Business Analyst (Squad 3)** | Xác nhận 8 User Stories, Gherkin AC, `RTM_HUB.csv` & quy tắc `BR-01`, `BR-02`, `FR-OMS-04`, `BR-04` | **Approved for Staging** | `2026-12-20` |
| **Backend Developer (NestJS)** | Xác nhận hợp đồng 10 REST endpoints, Redis key TTLs, `InternalApiKeyGuard`, multi-stage `Dockerfile` | **Approved for Staging** | `2026-12-20` |
| **QA / Test Engineer** | Xác nhận 13/13 unit tests `PASS`, 5 defect đã `Closed` trong `DEFECT_LOG_HUB.csv` | **Approved for Staging** | `2026-12-20` |
| **Tech Lead / DevOps** | Ghi nhận điều kiện thoát Staging: đóng `RISK-02`, `RISK-03`, `RISK-06` & benchmark `p95 <= 150ms` | **Conditional Sign-Off** | `2026-12-20` |

---

## PART B — 10 Hard Integration BA / Technical BA Interview Questions & STAR Answers

Dưới đây là 10 câu hỏi phỏng vấn thực chiến cấp độ **Senior / Technical Business Analyst (Integration)** được giải đáp theo mô hình **STAR** dựa trực tiếp trên mã nguồn thật của `omnichannel-hub`.

---

### Q1. Vì sao không dùng câu lệnh kiểm tra `GET` rồi mới `SET` trong Redis cho Payment Webhook? Làm sao ngăn race condition khi 2 webhook VietQR đến cùng một mili-giây?

- **S (Situation):** VietQR và MoMo tự động retry webhook khi mạng chậm, tạo khả năng hai request mang cùng `idempotency_key` chạm vào `omnichannel-hub` gần như đồng thời.
- **T (Task):** Thiết kế cơ chế khóa chống trùng lặp tuyệt đối để chỉ **1** request gọi sang Odoo Core (`POST /api/v1/erp/oms/payments/webhook`).
- **A (Action):** Trong `src/webhook/webhook.service.ts` và `src/common/redis/redis.service.ts`, thay vì tách `GET` + `SET` (gặp lỗ hổng TOCTOU), chúng tôi sử dụng lệnh nguyên tử duy nhất `SET idempotency:payment:{key} "LOCKED" NX EX 60`.
  - Chỉ request đầu tiên nhận `"OK"` mới được phép gọi Odoo.
  - Request đến sau thấy `lockAcquired === false` sẽ gọi `handleExistingIdempotencyKey`: nếu giá trị vẫn là `"LOCKED"` (hoặc `null` do race nhỏ ngay ranh giới hết hạn) thì trả `HTTP 409 ERR_PAYMENT_IN_PROGRESS`; nếu đã là JSON Envelope thì replay `HTTP 200 PAYMENT_RECORDED` từ cache `86400s`.
- **R (Result):** Đảm bảo tỷ lệ hạch toán trùng thanh toán bằng `0%` ngay cả khi cổng thanh toán bắn đồng thời; kiểm chứng tự động qua `TC-015`, `TC-016`, `TC-017`.

---

### Q2. Khi khóa Redis đã chiếm được (`LOCKED`) nhưng Odoo Core bị timeout hoặc sập 502, chuyện gì xảy ra nếu bạn quên giải phóng khóa?

- **S (Situation):** Trong `WebhookService.processPaymentWebhook`, khóa được đặt TTL `60s`. Nếu lần gọi đầu tiên tới Odoo gặp lỗi mạng/timeout (`15000ms`), giao dịch chưa hề được hạch toán.
- **T (Task):** Tránh để cổng thanh toán bị chặn vô lý bằng `HTTP 409` trong suốt `60s` còn lại khi retry hợp lệ.
- **A (Action):** Đây là chính bài học từ **BUG-HUB-03**: bọc toàn bộ lời gọi `this.odooClient.forwardPaymentWebhook(...)` trong `try / catch`. Tại khối `catch`, gọi `await this.redisService.releaseLock(redisKey)` (lệnh `DEL`) trước khi `throw error`. Ngược lại, nếu process Node.js crash đột ngột (không kịp chạy `catch`), TTL `60s` đóng vai trò chốt an toàn tự giải phóng khóa.
- **R (Result):** Cổng thanh toán retry ngay lập tức sau sự cố tạm thời sẽ thành công bình thường (`TC-018`: attempt 1 `DEL` lock, attempt 2 trả `payment_id=509`).

---

### Q3. Tại sao lại chọn trả `HTTP 202` qua BullMQ cho tuyển sinh Flashsale thay vì xử lý đồng bộ? Bạn chống trùng job như thế nào?

- **S (Situation):** Chiến dịch Flashsale tạo burst truy cập lớn trên Landing Page; mỗi request tạo đơn trên Odoo Core phải kiểm tra hạn mức nợ (`BR-01`), giữ chỗ lớp và có thể chờ tới vài giây (timeout client `15000ms`).
- **T (Task):** Giữ phản hồi Landing Page nhanh (`p95 <= 150ms`) nhưng vẫn không mất đơn và không tạo trùng job khi phụ huynh bấm nút gửi lại nhiều lần.
- **A (Action):** Trong `src/enrollment/enrollment.controller.ts`, áp dụng **chốt chặn 2 lớp**:
  1. Kiểm tra cache Redis `enrollment:status:{idempotency_key}` trước: nếu đã tồn tại và `status !== 'FAILED'`, trả ngay `HTTP 202 ENROLLMENT_QUEUED` mà không đẩy thêm job.
  2. Đẩy job `'process-enrollment'` vào BullMQ `enrollment_queue` với `jobId: dto.idempotency_key`, `attempts: 3`, `backoff: { type: 'exponential', delay: 2000 }`, `removeOnComplete: 1000`, `removeOnFail: 1000`.
  Sau đó `src/enrollment/enrollment.processor.ts` xử lý bất đồng bộ; nếu thất bại ở lần thử cuối (`job.attemptsMade + 1 >= maxAttempts`), lưu `status: 'FAILED'` để phân biệt rõ và cho phép gửi lại hợp lệ.
- **R (Result):** Phụ huynh nhận `HTTP 202` ngay lập tức, loại bỏ nguy cơ timeout và double-enqueue (`TC-001`, `TC-002`, `TC-003`, `TC-HUB-004`).

---

### Q4. Hãy kể lại một bug tích hợp chéo ngôn ngữ (cross-service contract bug) bạn đã phát hiện giữa Java và NestJS (`BUG-HUB-01` / `BUG-001`)!

- **S (Situation):** Dịch vụ Java Spring Boot (`ap-reconciliation-engine`) gửi cảnh báo sai lệch đối soát 3 chiều (`BR-04`) sang `omnichannel-hub` (NestJS) kèm trường `message` mô tả chi tiết lỗi (ví dụ `"Phát hiện sai lệch 8 vs 10"`).
- **T (Task):** Đảm bảo thông báo Telegram gửi cho Kế toán trưởng không bị mất nội dung chi tiết sai lệch.
- **A (Action):** Khi kiểm tra `src/main.ts`, `ValidationPipe` được bật `whitelist: true` — tính năng bảo mật tự động **lột bỏ (strip)** mọi thuộc tính không được khai báo decorator `class-validator` trong DTO. Do ban đầu `AssetMaintenanceAlertDto` chỉ có các trường AMS, trường `message` và `summary` từ Java bị xóa âm thầm mà không báo lỗi HTTP 400! Chúng tôi bổ sung đầy đủ decorator `@IsOptional() @IsString()` cho `summary`, `message`, `reconciliation_id`, `po_number`, `supplier_invoice_number`, `vendor_name`, `severity`, `discrepancies` và sửa `formatApDiscrepancyMessage` đọc `dto.summary || dto.message`.
- **R (Result):** Đã đóng **BUG-HUB-01** (`BUG-001`) và khóa hồi quy vĩnh viễn bằng `TC-039` chạy `ValidationPipe` thật trong `test/telegram-bot.service.spec.ts`. Đồng thời khi rà soát lại `NotificationController.dispatchApDiscrepancyAlert`, tôi cũng chủ động ghi nhận `RISK-01` rằng endpoint alias `/ap-discrepancy` cần map thêm `message: dto.message`.

---

### Q5. Khi Quản lý chi nhánh bấm nút `[Phê duyệt]` trên Telegram sau 2 ngày, bot lấy lại thông tin đơn hàng (`order_id` / `reference_code`) bằng cách nào?

- **S (Situation):** Callback data của Telegram inline keyboard bị giới hạn kích thước nhỏ (64 bytes), không đủ chứa toàn bộ payload nghiệp vụ của đơn hàng.
- **T (Task):** Giữ callback data gọn nhẹ nhưng vẫn khôi phục chính xác ngữ cảnh chứng từ khi Quản lý bấm nút duyệt sau nhiều giờ hoặc nhiều ngày.
- **A (Action):** Trong `src/telegram-bot/telegram-bot.service.ts`:
  - Callback data chỉ mang format `APR:APPROVED:{approval_request_id}` hoặc `APR:REJECTED:{approval_request_id}`.
  - Trước khi gửi tin nhắn Telegram, service lưu `StoredApprovalContext` (`approval_request_id`, `approval_type`, `reference_code`) vào Redis key `tg:approval:{approval_request_id}` với **TTL 7 ngày (`86400 * 7 = 604800s`)**.
  - Khi nhận callback regex `/^APR:(APPROVED|REJECTED):(.+)$/`, handler tra lại Redis rồi gọi `POST /api/v1/erp/bpm/approvals/decision`. Nếu sau 7 ngày key đã hết hạn, hệ thống vẫn fallback an toàn về `approval_type: 'TUITION_CREDIT_LIMIT'` và `reference_code: approvalRequestId`.
- **R (Result):** Đáp ứng luồng Human-in-the-Loop (`BR-01`) bền bỉ mà không phình payload callback và không cần truy vấn DB Odoo từ hub.

---

### Q6. Tại sao phải thiết kế `MOCK_MODE` cho `TelegramBotService`? Nó mang lại giá trị gì cho BA, DEV và QA?

- **S (Situation):** Trong môi trường local offline, Docker standalone hay pipeline GitHub Actions CI, hệ thống không có `TELEGRAM_BOT_TOKEN` thật và không nên mở kết nối polling ra `api.telegram.org`.
- **T (Task):** Tránh ứng dụng crash lúc khởi động (`BUG-HUB-05`) đồng thời vẫn kiểm thử được đầy đủ luồng nghiệp vụ `BR-01`, `/checkin` và cảnh báo AMS/AP.
- **A (Action):** Trong `src/telegram-bot/telegram-bot.service.ts`, nếu `TELEGRAM_BOT_TOKEN` rỗng hoặc bằng `'dummy_token'` (không phân biệt hoa/thường), service tự động bật `this.mockMode = true`, bỏ qua `new Telegraf(...)` / `bot.launch()`, ghi log đầy đủ HTML message + nút bấm, và cấp `telegram_message_id` giả lập tăng tuần tự từ `99401`. Khi `LIVE` mà `bot.launch()` lỗi mạng, lỗi cũng được bắt và log fallback để không kéo sập REST API.
- **R (Result):** Pipeline CI và QA chạy trọn vẹn 13/13 unit tests và kịch bản E2E (`/telegram/simulate-approval`, `/simulate-checkin`) độc lập hoàn toàn với Internet (`TC-HUB-010`).

---

### Q7. Làm sao bạn bảo mật các endpoint nhận cảnh báo nội bộ (`/notifications/*`) chống lại timing attack và lỗi quên cấu hình secret?

- **S (Situation):** Hai endpoint `/api/v1/hub/notifications/asset-maintenance` và `/ap-discrepancy` mở cho Odoo Core và Java AP Engine gọi nội bộ bằng header `X-Internal-Api-Key`.
- **T (Task):** Đảm bảo không thể dò secret theo thời gian phản hồi và không có tình huống "fail-open" khi biến môi trường bị thiếu.
- **A (Action):** Trong `src/common/guards/internal-api-key.guard.ts`:
  - Đọc `INTERNAL_SERVICE_SECRET` và `ODOO_API_KEY` từ `ConfigService`. Nếu cả hai đều trống -> ném ngay `401 ERR_SERVICE_SECRET_NOT_CONFIGURED` (fail-closed).
  - Trong `matchesAnySecret`, chuyển sang `Buffer.from(..., 'utf8')`, kiểm tra bằng độ dài rồi so sánh bằng **`crypto.timingSafeEqual`** (constant-time) thay vì toán tử `===` (**BUG-HUB-04**).
  - Nếu thiếu hoặc sai key -> ném `401 ERR_UNAUTHORIZED` được `AllExceptionsFilter` chuẩn hóa theo Error Envelope.
- **R (Result):** Đạt chuẩn bảo mật service-to-service và kiểm chứng tự động qua `TC-051`.

---

### Q8. Vì sao `omnichannel-hub` phải dùng một endpoint duy nhất `asset-maintenance` kiêm cả cảnh báo AP, rồi lại tách thêm `ap-discrepancy`? Quản lý hợp đồng API như thế nào?

- **S (Situation):** Ở giai đoạn đầu tích hợp, Odoo AMS và Java AP Engine đều có nhu cầu đẩy cảnh báo sang Telegram qua hub. Sau đó yêu cầu mở rộng cần phân nhóm người nhận rõ rệt: thiết bị bảo trì về nhóm Kỹ thuật (`TELEGRAM_TECH_CHAT_ID`), còn sai lệch đối soát `BR-04` về nhóm Kế toán/Quản lý (`TELEGRAM_MANAGER_CHAT_ID`).
- **T (Task):** Đảm bảo tương thích ngược với caller cũ đang gọi `/asset-maintenance` nhưng vẫn cung cấp hợp đồng sạch, rõ nghĩa cho tích hợp mới.
- **A (Action):**
  - Giữ `/notifications/asset-maintenance` tương thích ngược: tự phát hiện `isApDiscrepancy = (maintenance_type === 'AP_RECONCILIATION_DISCREPANCY' || Boolean(reconciliation_id || po_number || discrepancies?.length))` để định tuyến và chọn đúng template HTML.
  - Bổ sung `/notifications/ap-discrepancy` dùng `ApDiscrepancyAlertDto` (yêu cầu rõ `reconciliation_id`, `po_number`, `supplier_invoice_number`, tự sinh `alert_id = "AP-{reconciliation_id}"` và `severity = "HIGH"` nếu caller bỏ trống).
  - Công bố rõ khác biệt hợp đồng và lưu ý trường `summary` vs `message` trong [API_CONTRACT_HUB.md](./API_CONTRACT_HUB.md).
- **R (Result):** Không phá vỡ tích hợp hiện có, giảm rủi ro nhầm kênh nhận cảnh báo tài chính (`BR-04`).

---

### Q9. Tại sao nâng cấp `Dockerfile` sang multi-stage build (`BUG-HUB-02` / `BUG-009`) lại là quyết định quan trọng của một Technical BA / QA Lead?

- **S (Situation):** Bản `Dockerfile` ban đầu chạy `npm run start:dev` (Nest watch mode) ngay trong container runtime.
- **T (Task):** Loại bỏ rủi ro hiệu năng, bảo mật và sai lệch giữa bản test và bản deploy Production.
- **A (Action):** Trong giai đoạn hardening (**BUG-HUB-02** / `BUG-009`), đề xuất và xác minh `Dockerfile` 2 tầng dùng `node:20-alpine`:
  - Stage `builder`: copy `package*.json`, cài đủ deps, chạy `npm run build` sinh `dist/`.
  - Stage `production`: đặt `NODE_ENV=production`, chỉ chạy `npm install --omit=dev && npm cache clean --force`, copy duy nhất `/app/dist` và chạy `CMD ["node", "dist/main"]`.
  - Kết hợp `healthcheck` dùng Node `fetch('http://127.0.0.1:3000/health')` trong `docker-compose.yml` để orchestrator tự nhận biết khi service `DEGRADED` hoặc sẵn sàng.
- **R (Result):** Giảm kích thước image, loại bỏ TypeScript compiler & watch overhead khỏi runtime, đảm bảo chạy đúng artifact đã kiểm thử (`TC-HUB-009`).

---

### Q10. Nếu được nâng cấp hệ thống lên quy mô chuỗi 50 chi nhánh với 10.000 đơn Flashsale/giờ và tiền thật từ ngân hàng, bạn sẽ ưu tiên 3 hạng mục kỹ thuật nào đầu tiên?

- **S (Situation):** Phiên bản `v1.0.0` đã hoàn thiện luồng lõi, đạt `13/13` unit tests và sẵn sàng cho Staging nhưng tài liệu UAT đã chỉ rõ các rủi ro tồn đọng (`RISK-01..06`).
- **T (Task):** Lập thứ tự ưu tiên theo tác động rủi ro kinh doanh (Risk-based Prioritization) thay vì làm dàn trải.
- **A (Action):**
  1. **Payment Security & Observability (`RISK-06`, `RISK-02`):** Thêm xác thực chữ ký HMAC cho webhook VietQR/MoMo (chống giả mạo giao dịch thanh toán), đồng thời tắt/bảo vệ hai endpoint `/telegram/simulate-*` ở Production.
  2. **Fix Minor Contract Gap & Reproducible Build (`RISK-01`, `RISK-04`):** Bổ sung `message: dto.message` trong `dispatchApDiscrepancyAlert` và chuyển `npm install` sang `npm ci` trong `Dockerfile`.
  3. **Load Testing & Dead-Letter Alerting (`RISK-05`):** Chạy benchmark k6 kiểm chứng `p95 <= 150ms` thực tế với Redis AOF, bổ sung dashboard theo dõi số job `failed` trong `enrollment_queue` và cảnh báo tự động khi `/health` trả `DEGRADED`.
- **R (Result):** Lộ trình nâng cấp gắn chặt với bảo toàn doanh thu (`0%` giả mạo/trùng lặp thanh toán) và độ tin cậy vận hành trước khi scale ra nhiều cơ sở.
