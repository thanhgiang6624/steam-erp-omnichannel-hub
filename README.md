# STEAM ERP — Project 2: Omnichannel Integration & Payment BPM Hub

[![CI](https://github.com/thanhgiang6624/steam-erp-omnichannel-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/thanhgiang6624/steam-erp-omnichannel-hub/actions/workflows/ci.yml)

> **Role:** Technical Business Analyst (`BA × DEV × TEST`)  
> **Bounded Context:** Part 2 of 3 in the STEAM ERP Polyglot Ecosystem (Async Absorption, Payment Idempotency & Telegram BPM)  
> **Tech Stack:** `TypeScript`, `NestJS 10`, `BullMQ 5`, `Redis 7`, `Telegraf 4`, `Docker Multi-Stage`

---

## 1. Interactive Standalone Demo (Zero Docker, Persistent State)

Launch the unified **Enterprise Light Web UI** and all **10 REST contract endpoints** in one command using pure **Node.js 20 stdlib** (no Redis, Odoo, or live Telegram token required):

```bash
npm run demo
# Open http://localhost:3000
```

- **Persistent Local Storage:** Every state change is saved atomically to `demo/data/state.json` (`.tmp` → rename) and survives browser refreshes and server restarts; click **Khôi phục dữ liệu mẫu** in the topbar to reset.
- **4 Interactive Workspaces** ([`demo/index.html`](./demo/index.html) + [`demo/run-demo.js`](./demo/run-demo.js)):
  1. **Flashsale BullMQ Queue:** Submit single enrollments (`HTTP 202`) or fire a 5+1 burst with `idempotency_key` deduplication, tracking async `QUEUED → CONFIRMED / PENDING_CREDIT_APPROVAL` (`BR-01`).
  2. **Payment Idempotency Guard (`Redis SET NX EX 60`):** Verify first-pass `200`, cached `24h` replay (`0` upstream calls), concurrent lock `409 ERR_PAYMENT_IN_PROGRESS`, and `502` upstream-error `DEL` lock release with live Redis TTL table.
  3. **Telegram Bot Inbox (`MOCK_MODE`) & `/checkin`:** Click live inline Approve/Reject buttons on `BR-01` credit cards and submit instructor `/checkin` commands.
  4. **Internal Alerts & Security Guard:** Test AMS maintenance and Java AP `BR-04` discrepancy alerts with valid (`200`) vs missing/wrong `X-Internal-Api-Key` (`401`), plus slide-over JSON Envelope trace.

---

## 2. Business Problem & Ownership (`BA × DEV × TEST`)

Multi-branch STEAM enrollment campaigns and bank webhooks expose core ERPs to three critical integration risks: flashsale traffic spikes causing timeouts or duplicate orders, retried VietQR/MoMo webhooks double-posting tuition payments, and slow manual credit approvals (`BR-01 > 5,000,000 VND`) or siloed operational alerts.

| Discipline | Concrete Deliverables Owned | Key Artifacts |
| :--- | :--- | :--- |
| **Business Analysis (`BA`)** | Defined flashsale queuing rules, atomic payment idempotency states, Telegram HITL UX (`LIVE` & `MOCK_MODE`), 8 INVEST User Stories with Gherkin ACs, and RTM. | [`docs/BRD.md`](./docs/BRD.md), [`docs/SRS.md`](./docs/SRS.md), [`docs/RTM.csv`](./docs/RTM.csv) |
| **Engineering (`DEV`)** | Built NestJS 10 modular hub (`EnrollmentModule`, `WebhookModule`, `TelegramBotModule`), BullMQ `enrollment_queue` (3 retries, `2000ms` backoff), Redis `SET NX EX 60`, `crypto.timingSafeEqual` guard, and multi-stage [`Dockerfile`](./Dockerfile). | [`docs/API_SPEC.md`](./docs/API_SPEC.md), [`Dockerfile`](./Dockerfile), [`docker-compose.yml`](./docker-compose.yml) |
| **Quality Assurance (`TEST`)** | Authored 24 traceable test cases, resolved 5 tracked defects (incl. `BUG-001` DTO whitelist & `BUG-009` prod Dockerfile), and verified 20 automated tests via `npm test`. | [`docs/TEST_CASES.csv`](./docs/TEST_CASES.csv), [`docs/UAT_REPORT.md`](./docs/UAT_REPORT.md), [`demo/demo.spec.js`](./demo/demo.spec.js) |

---

## 3. Architecture & Core Business Rules

```mermaid
flowchart LR
    LP["Landing Page (Flashsale)"] -->|"POST /enrollments (HTTP 202)"| EC["EnrollmentController"]
    EC -->|"jobId = idempotency_key"| BQ["BullMQ: enrollment_queue (Redis)"]
    BQ -->|"3 retries / 2000ms backoff"| EP["EnrollmentProcessor"]
    EP -->|"POST /api/v1/erp/oms/enrollments"| ODOO["Odoo Core (Project 1)"]
    EP -->|"BR-01: PENDING_CREDIT_APPROVAL"| TG["TelegramBotService (LIVE / MOCK_MODE)"]

    PG["VietQR / MoMo Webhook"] -->|"POST /webhooks/*"| WC["WebhookController"]
    WC -->|"SET NX EX 60 (LOCKED)"| WS["WebhookService (Idempotency Guard)"]
    WS -->|"First-time only"| ODOO

    ODOO -->|"AMS Maintenance Alert"| NC["NotificationController (X-Internal-Api-Key)"]
    AP["Java AP Engine (Project 3B)"] -->|"BR-04 AP Discrepancy"| NC
    NC --> TG
    TG -->|"Inline Approval /checkin"| ODOO
```

| Mechanism | Domain | Enforced Logic & SLA | Source |
| :--- | :--- | :--- | :--- |
| **BullMQ Absorption** | Enrollment | Returns `HTTP 202 ENROLLMENT_QUEUED` (`p95 <= 150ms`), deduplicates non-`FAILED` keys in Redis, and retries `3x` with exponential `2000ms` backoff. | [`enrollment.controller.ts`](./src/enrollment/enrollment.controller.ts), [`enrollment.processor.ts`](./src/enrollment/enrollment.processor.ts) |
| **Payment Idempotency** | Webhooks | Acquires `SET idempotency:payment:{key} "LOCKED" NX EX 60`; caches completed `200` Envelope for `24h`, rejects concurrent in-flight calls with `409`, and releases lock (`DEL`) on upstream failure. | [`webhook.service.ts`](./src/webhook/webhook.service.ts) |
| **Telegram HITL BPM** | Notifications | Pushes `BR-01` inline approval cards (`tg:approval:{id}`, `7d` TTL), handles `/checkin`, and activates automatic `MOCK_MODE` when `TELEGRAM_BOT_TOKEN` is unset or `dummy_token`. | [`telegram-bot.service.ts`](./src/telegram-bot/telegram-bot.service.ts) |
| **Internal Auth & DTOs** | Security | Enforces `X-Internal-Api-Key` via `crypto.timingSafeEqual` and preserves Java AP alert `message` & `summary` fields across `ValidationPipe` (`BUG-001`). | [`internal-api-key.guard.ts`](./src/common/guards/internal-api-key.guard.ts), [`notification.controller.ts`](./src/telegram-bot/notification.controller.ts) |

---

## 4. REST API & Integration Contracts

All endpoints use **`snake_case` JSON Envelope** (`success`, `code`, `message`, `data`/`errors`, `timestamp`) (full request/response schemas and Redis TTL tables in [`docs/API_SPEC.md`](./docs/API_SPEC.md)):

| Method | Endpoint | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Service, Redis & persistence liveness check (`UP` / `DEGRADED`) |
| `POST` | `/api/v1/hub/enrollments` | Public | Enqueue enrollment into BullMQ `enrollment_queue` (`HTTP 202`) |
| `GET` | `/api/v1/hub/enrollments/:idempotencyKey` | Public | Query cached enrollment status from Redis (`404` if unknown) |
| `POST` | `/api/v1/hub/webhooks/payment` | Public | Generic payment webhook (`gateway` required) with Redis Idempotency Guard |
| `POST` | `/api/v1/hub/webhooks/vietqr` | Public | VietQR payment webhook (`200` / `409` / `502` unlock) |
| `POST` | `/api/v1/hub/webhooks/momo` | Public | MoMo payment webhook (`200` / `409` / `502` unlock) |
| `POST` | `/api/v1/hub/notifications/asset-maintenance` | `X-Internal-Api-Key` | Receive AMS maintenance or AP discrepancy alerts (`message` & `summary` preserved) |
| `POST` | `/api/v1/hub/notifications/ap-discrepancy` | `X-Internal-Api-Key` | Dedicated endpoint for Java AP 3-way matching discrepancy alerts (`BR-04`) |
| `POST` | `/api/v1/hub/telegram/simulate-approval` | Test / Mock | Simulate Branch Manager `[Approve]` / `[Reject]` callback in `MOCK_MODE` |
| `POST` | `/api/v1/hub/telegram/simulate-checkin` | Test / Mock | Simulate instructor `/checkin` command in `MOCK_MODE` |

---

## 5. Full Production Stack (Docker Compose)

Run the production multi-stage **NestJS 10 + Redis 7** stack (`CMD ["node", "dist/main"]`):

```bash
cp .env.example .env
docker compose up --build -d
curl http://localhost:3000/health
```

---

## 6. Automated Test Suites

Run the TypeScript production build and all **20 automated tests** (`node:test`, zero external Redis/Odoo required):

```bash
npm run build
npm test
```

| Suite | File | Verified Coverage |
| :--- | :--- | :--- |
| **Payment Idempotency** | [`test/webhook.service.spec.ts`](./test/webhook.service.spec.ts) | **4 tests** (`TC-015`–`TC-018`, `TC-HUB-005`): first pass, `200` replay, `409` lock, `DEL` unlock, gateway validation |
| **BullMQ Enrollment** | [`test/enrollment.spec.ts`](./test/enrollment.spec.ts) | **3 tests** (`TC-001`–`TC-003`, `TC-006`, `TC-HUB-004`): enqueue, dedup, `404`, `BR-01` Telegram trigger, `FAILED` cache |
| **Telegram & DTO Guard** | [`test/telegram-bot.service.spec.ts`](./test/telegram-bot.service.spec.ts) | **3 tests** (`TC-HUB-010`, `TC-039` `BUG-001`, `TC-048`): `MOCK_MODE`, AP alert DTO regression, `/checkin` |
| **Internal API Auth** | [`test/internal-api-key.guard.spec.ts`](./test/internal-api-key.guard.spec.ts) | **3 tests** (`TC-051`): missing, invalid, and valid `X-Internal-Api-Key` |
| **Standalone Demo E2E** | [`demo/demo.spec.js`](./demo/demo.spec.js) | **7 tests** (`TC-DEMO-01`–`TC-DEMO-07`): full live demo endpoints, flashsale burst, lock/unlock, and atomic restart persistence |

---

## 7. BA / DEV / TEST Documentation Index

| # | Document | Discipline | Scope & Deliverables |
| :-: | :--- | :--- | :--- |
| 1 | [`docs/BRD.md`](./docs/BRD.md) | `BA` | Business Problem, KPIs, Scope (In/Out), RACI, As-Is/To-Be Mermaid Flows, `BR-01`–`BR-05`, NFRs (`p95 <= 150ms`) |
| 2 | [`docs/SRS.md`](./docs/SRS.md) | `BA` | 8 INVEST User Stories, Gherkin AC (`Given/When/Then`), Telegram Bot UX & Inline Keyboard Specifications |
| 3 | [`docs/API_SPEC.md`](./docs/API_SPEC.md) | `DEV / BA` | 10 REST API JSON Contracts, `InternalApiKeyGuard`, Redis/BullMQ Key & TTL Schema, Sequence Diagrams & Error Catalog |
| 4 | [`docs/RTM.csv`](./docs/RTM.csv) | `BA ↔ TEST` | Requirements Traceability Matrix (`FR`/`BR`/`NFR` → Module/Endpoint → `TC-*` IDs) |
| 5 | [`docs/TEST_CASES.csv`](./docs/TEST_CASES.csv) | `TEST` | 24 Functional, Concurrency, DTO Regression, Security & Demo E2E Test Cases with Test Data (RFC 4180) |
| 6 | [`docs/UAT_REPORT.md`](./docs/UAT_REPORT.md) | `BA ↔ DEV ↔ TEST` | Defect Log (`BUG-HUB-01`–`05`), Interactive Demo Script, UAT Sign-Off, Residual Risks & 5 STAR Interview Bullets |

**CI Pipeline:** [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)
