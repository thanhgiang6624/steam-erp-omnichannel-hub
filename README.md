# Project 2: Omnichannel Integration & BPM Hub (`omnichannel-hub`)

Service điều phối đa kênh thời gian thực (TypeScript / NestJS / BullMQ / Redis / Telegraf) trong hệ sinh thái **STEAM ERP Ecosystem**.

## 1. Vai trò trong Kiến trúc

`project-2-omnichannel-hub` đóng vai trò lớp đệm bất đồng bộ (Async Absorption Layer) và điều phối thông báo / phê duyệt từ xa (BPM Hub):

- **Hứng đơn Tuyển sinh (`EnrollmentModule`):** Tiếp nhận request từ Landing Page (`POST /api/v1/hub/enrollments`), đẩy vào BullMQ `enrollment_queue` (chống trùng lặp qua `jobId = idempotency_key`), worker gọi `POST /api/v1/erp/oms/enrollments` sang Odoo Core và kích hoạt Telegram Approval nếu vi phạm hạn mức nợ **BR-01** (`PENDING_CREDIT_APPROVAL`).
- **Bảo vệ Lũy đẳng Thanh toán (`WebhookModule`):** Tiếp nhận Webhook từ VietQR / MoMo (`POST /api/v1/hub/webhooks/payment`, `/vietqr`, `/momo`), khóa nguyên tử bằng Redis `SET NX EX` (`idempotency:payment:{key}`), đảm bảo mỗi giao dịch chỉ hạch toán sang Odoo tối đa 1 lần (FR-OMS-04).
- **Telegram Bot & Cảnh báo Vận hành (`TelegramBotModule`):**
  - Chạy an toàn ở **`MOCK_MODE`** khi `TELEGRAM_BOT_TOKEN` rỗng hoặc bằng `dummy_token`.
  - Hỗ trợ inline button `[Phê duyệt]` / `[Từ chối]` gọi `POST /api/v1/erp/bpm/approvals/decision`.
  - Hỗ trợ lệnh `/checkin` giảng viên gọi `POST /api/v1/erp/hrm/instructor-checkin`.
  - Tiếp nhận cảnh báo bảo trì thiết bị AMS (`POST /api/v1/hub/notifications/asset-maintenance`) và cảnh báo sai lệch đối soát 3 chiều AP (`POST /api/v1/hub/notifications/ap-discrepancy`), có bảo vệ bằng `X-Internal-Api-Key`.

## 2. Cấu trúc Thư mục

```text
project-2-omnichannel-hub/
├── Dockerfile
├── nest-cli.json
├── package.json
├── tsconfig.json
├── tsconfig.build.json
├── docs/
│   └── INTEGRATION_FLOW.md
└── src/
    ├── app.module.ts
    ├── main.ts
    ├── common/
    │   ├── common.module.ts
    │   ├── health.controller.ts
    │   ├── dto/api-response.dto.ts
    │   ├── filters/http-exception.filter.ts
    │   ├── guards/internal-api-key.guard.ts
    │   ├── odoo/odoo-client.service.ts
    │   └── redis/redis.service.ts
    ├── enrollment/
    │   ├── enrollment.controller.ts
    │   ├── enrollment.module.ts
    │   ├── enrollment.processor.ts
    │   └── dto/create-enrollment.dto.ts
    ├── webhook/
    │   ├── webhook.controller.ts
    │   ├── webhook.module.ts
    │   ├── webhook.service.ts
    │   └── dto/payment-webhook.dto.ts
    └── telegram-bot/
        ├── notification.controller.ts
        ├── telegram-bot.module.ts
        ├── telegram-bot.service.ts
        └── dto/notification.dto.ts
```

## 3. Danh sách Endpoints

| Method | Endpoint | Auth | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Kiểm tra trạng thái service & kết nối Redis |
| `POST` | `/api/v1/hub/enrollments` | Public | Đưa đơn đăng ký khóa học vào BullMQ `enrollment_queue` (HTTP 202) |
| `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | Public | Tra cứu trạng thái xử lý đơn đăng ký từ Redis |
| `POST` | `/api/v1/hub/webhooks/payment` | Public | Webhook thanh toán tổng quát với Redis Idempotency Guard (HTTP 200) |
| `POST` | `/api/v1/hub/webhooks/vietqr` | Public | Webhook VietQR (HTTP 200) |
| `POST` | `/api/v1/hub/webhooks/momo` | Public | Webhook MoMo (HTTP 200) |
| `POST` | `/api/v1/hub/notifications/asset-maintenance` | `X-Internal-Api-Key` | Nhận cảnh báo bảo trì AMS hoặc sai lệch AP từ Odoo / Java |
| `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `X-Internal-Api-Key` | Endpoint chuyên biệt cho cảnh báo sai lệch đối soát 3 chiều (Project 3B) |
| `POST` | `/api/v1/hub/telegram/simulate-approval` | Test/Mock | Giả lập Quản lý bấm nút Duyệt/Từ chối trên Telegram để test E2E |
| `POST` | `/api/v1/hub/telegram/simulate-checkin` | Test/Mock | Giả lập Giảng viên gõ `/checkin` trên Telegram để test E2E |

## 4. Biến Môi trường (Environment Variables)

| Biến | Bắt buộc | Mô tả |
| :--- | :--- | :--- |
| `PORT` | Không (mặc định `3000`) | Cổng HTTP của NestJS |
| `REDIS_HOST` | Có | Hostname Redis (Docker: `redis-cache`) |
| `REDIS_PORT` | Có (mặc định `6379`) | Cổng Redis |
| `REDIS_PASSWORD` | Tùy môi trường | Mật khẩu Redis |
| `ODOO_BASE_URL` | Có | URL nội bộ Odoo Core (Docker: `http://odoo-core:8069`) |
| `INTERNAL_SERVICE_SECRET` / `ODOO_API_KEY` | Có | Secret chung cho header `X-Internal-Api-Key` |
| `TELEGRAM_BOT_TOKEN` | Không | Để trống hoặc `dummy_token` để chạy `MOCK_MODE` |
| `TELEGRAM_MANAGER_CHAT_ID` | Không | Chat ID nhóm Quản lý / Kế toán trưởng |
| `TELEGRAM_TECH_CHAT_ID` | Không | Chat ID nhóm Kỹ thuật & Vận hành |

## 5. Chạy Local & Build

```bash
npm install
npm run build
npm run start:dev
```

Xem chi tiết các luồng tích hợp tại [docs/INTEGRATION_FLOW.md](./docs/INTEGRATION_FLOW.md).
