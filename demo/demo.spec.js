'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDemoServer, DEFAULT_INTERNAL_SECRET } = require('./run-demo');

async function startServer(extraOptions = {}) {
  const server = createDemoServer({
    queueDelayMs: 25,
    internalSecret: DEFAULT_INTERNAL_SECRET,
    ...extraOptions,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { server, baseUrl };
}

async function reqJson(baseUrl, path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('TC-DEMO-01: /health, enrollment enqueue, dedup, and 404 lookup', async (t) => {
  const { server, baseUrl } = await startServer();
  t.after(() => server.close());

  const health = await reqJson(baseUrl, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.code, 'HEALTHY');
  assert.equal(health.body.data.redis, 'CONNECTED');

  const dto = {
    idempotency_key: 'ENR-DEMO-100',
    source_channel: 'LANDING_PAGE_STEAM',
    student: {
      full_name: 'Nguyen Minh Khoi',
      phone: '0912345678',
      email: 'khoi.nm@example.com',
      parent_name: 'Nguyen Van Hung',
      parent_phone: '0987654321',
    },
    course_code: 'STEAM-ROBOTICS-101',
    classroom_code: 'CLS-HN01-T7CN',
    tuition_fee: 4500000,
    paid_amount: 1500000,
    payment_method: 'VIETQR',
  };

  const first = await reqJson(baseUrl, '/api/v1/hub/enrollments', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
  assert.equal(first.status, 202);
  assert.equal(first.body.code, 'ENROLLMENT_QUEUED');

  const dup = await reqJson(baseUrl, '/api/v1/hub/enrollments', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
  assert.equal(dup.status, 202);
  assert.equal(dup.body.code, 'ENROLLMENT_QUEUED');

  await wait(80);

  const fetched = await reqJson(baseUrl, '/api/v1/hub/enrollments/ENR-DEMO-100');
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.data.status, 'CONFIRMED');

  const missing = await reqJson(baseUrl, '/api/v1/hub/enrollments/UNKNOWN-KEY');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'ERR_ENROLLMENT_NOT_FOUND');

  const state = await reqJson(baseUrl, '/api/demo/state');
  assert.equal(state.body.data.counters.odooEnrollmentCalls, 1);
  assert.equal(state.body.data.counters.duplicateEnrollmentHits, 1);
});

test('TC-DEMO-02: BullMQ async BR-01 processing pushes Telegram approval card', async (t) => {
  const { server, baseUrl } = await startServer();
  t.after(() => server.close());

  const enr = await reqJson(baseUrl, '/api/v1/hub/enrollments', {
    method: 'POST',
    body: JSON.stringify({
      idempotency_key: 'ENR-BR01-DEMO',
      source_channel: 'LANDING_PAGE_STEAM',
      student: {
        full_name: 'Le Gia Huy',
        phone: '0912000011',
        email: 'huy.lg@example.com',
        parent_name: 'Le Van B',
        parent_phone: '0988000011',
      },
      course_code: 'IOT-MAKER-102',
      classroom_code: 'CLS-HN01-T7CN',
      tuition_fee: 9000000,
      paid_amount: 2000000,
      payment_method: 'VIETQR',
    }),
  });
  assert.equal(enr.status, 202);

  await wait(80);

  const statusResp = await reqJson(baseUrl, '/api/v1/hub/enrollments/ENR-BR01-DEMO');
  assert.equal(statusResp.status, 200);
  assert.equal(statusResp.body.code, 'PENDING_CREDIT_APPROVAL');
  assert.equal(statusResp.body.data.status, 'PENDING_APPROVAL');
  assert.ok(statusResp.body.data.telegram_message_id >= 99401);

  const state = await reqJson(baseUrl, '/api/demo/state');
  assert.equal(state.body.data.approval_cards.length, 1);
  assert.equal(state.body.data.approval_cards[0].status, 'PENDING');
});

test('TC-DEMO-03: payment 200 first, 200 replay, 409 lock, and 502 DEL unlock retry', async (t) => {
  const { server, baseUrl } = await startServer();
  t.after(() => server.close());

  const payPayload = {
    idempotency_key: 'PAY-DEMO-01',
    transaction_ref: 'FT2634699887766',
    order_name: 'SO-2026-01042',
    amount: 5500000,
    paid_at: '2026-12-12T07:35:12Z',
  };

  // First pass
  const first = await reqJson(baseUrl, '/api/v1/hub/webhooks/vietqr', {
    method: 'POST',
    body: JSON.stringify(payPayload),
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.code, 'PAYMENT_RECORDED');

  // Duplicate replay -> 200 without calling Odoo again
  const replay = await reqJson(baseUrl, '/api/v1/hub/webhooks/vietqr', {
    method: 'POST',
    body: JSON.stringify(payPayload),
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.payment_id, first.body.data.payment_id);

  // Blank gateway rejected on generic /payment route
  const badGateway = await reqJson(baseUrl, '/api/v1/hub/webhooks/payment', {
    method: 'POST',
    body: JSON.stringify({ ...payPayload, idempotency_key: 'PAY-BAD-GW', gateway: '   ' }),
  });
  assert.equal(badGateway.status, 400);
  assert.equal(badGateway.body.code, 'ERR_VALIDATION_FAILED');

  // Simulated in-flight lock -> 409
  await reqJson(baseUrl, '/api/demo/webhooks/simulate-in-flight', {
    method: 'POST',
    body: JSON.stringify({ idempotency_key: 'PAY-LOCK-01' }),
  });
  const conflict = await reqJson(baseUrl, '/api/v1/hub/webhooks/momo', {
    method: 'POST',
    body: JSON.stringify({ ...payPayload, idempotency_key: 'PAY-LOCK-01' }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'ERR_PAYMENT_IN_PROGRESS');

  // Upstream fail -> 502 releases lock (DEL) so retry succeeds
  await reqJson(baseUrl, '/api/demo/webhooks/toggle-upstream-fail', {
    method: 'POST',
    body: JSON.stringify({ enabled: true }),
  });
  const failed = await reqJson(baseUrl, '/api/v1/hub/webhooks/vietqr', {
    method: 'POST',
    body: JSON.stringify({ ...payPayload, idempotency_key: 'PAY-FAIL-01' }),
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.code, 'ERR_ODOO_UNAVAILABLE');

  await reqJson(baseUrl, '/api/demo/webhooks/toggle-upstream-fail', {
    method: 'POST',
    body: JSON.stringify({ enabled: false }),
  });
  const retry = await reqJson(baseUrl, '/api/v1/hub/webhooks/vietqr', {
    method: 'POST',
    body: JSON.stringify({ ...payPayload, idempotency_key: 'PAY-FAIL-01' }),
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.code, 'PAYMENT_RECORDED');

  const state = await reqJson(baseUrl, '/api/demo/state');
  assert.equal(state.body.data.counters.odooPaymentCalls, 2); // PAY-DEMO-01 + retry PAY-FAIL-01
  assert.equal(state.body.data.counters.duplicatePaymentReplays, 1);
  assert.equal(state.body.data.counters.conflict409Count, 1);
});

test('TC-DEMO-04: X-Internal-Api-Key 401 vs 200 on AP & AMS alerts', async (t) => {
  const { server, baseUrl } = await startServer();
  t.after(() => server.close());

  const apBody = {
    reconciliation_id: 'REC-20261212-0019',
    po_number: 'PO-2026-0032',
    supplier_invoice_number: '0000843',
    summary: 'Phat hien sai lech 8 vs 10',
    discrepancies: [{ product_code: 'KIT-SPIKE-PRIME', reason: 'QUANTITY_EXCEEDS_GRN' }],
  };

  const missingKey = await reqJson(baseUrl, '/api/v1/hub/notifications/ap-discrepancy', {
    method: 'POST',
    body: JSON.stringify(apBody),
  });
  assert.equal(missingKey.status, 401);
  assert.equal(missingKey.body.code, 'ERR_UNAUTHORIZED');

  const wrongKey = await reqJson(baseUrl, '/api/v1/hub/notifications/ap-discrepancy', {
    method: 'POST',
    headers: { 'X-Internal-Api-Key': 'wrong_key' },
    body: JSON.stringify(apBody),
  });
  assert.equal(wrongKey.status, 401);
  assert.equal(wrongKey.body.code, 'ERR_UNAUTHORIZED');

  const okAp = await reqJson(baseUrl, '/api/v1/hub/notifications/ap-discrepancy', {
    method: 'POST',
    headers: { 'X-Internal-Api-Key': DEFAULT_INTERNAL_SECRET },
    body: JSON.stringify(apBody),
  });
  assert.equal(okAp.status, 200);
  assert.equal(okAp.body.code, 'NOTIFICATION_DISPATCHED');
  assert.equal(okAp.body.data.routed_channel, 'MANAGER');

  const okBug001 = await reqJson(baseUrl, '/api/v1/hub/notifications/asset-maintenance', {
    method: 'POST',
    headers: { 'X-Internal-Api-Key': DEFAULT_INTERNAL_SECRET },
    body: JSON.stringify({
      alert_id: 'AP-BUG001-01',
      maintenance_type: 'AP_RECONCILIATION_DISCREPANCY',
      reconciliation_id: 'REC-20261212-0019',
      po_number: 'PO-2026-0032',
      message: 'Sai lech 8 vs 10 qua message field',
    }),
  });
  assert.equal(okBug001.status, 200);
  assert.match(okBug001.body.data.rendered_text, /Sai lech 8 vs 10 qua message field/);
});

test('TC-DEMO-05: /telegram/simulate-approval and /simulate-checkin', async (t) => {
  const { server, baseUrl } = await startServer();
  t.after(() => server.close());

  await reqJson(baseUrl, '/api/v1/hub/enrollments', {
    method: 'POST',
    body: JSON.stringify({
      idempotency_key: 'ENR-APR-01',
      source_channel: 'LANDING_PAGE_STEAM',
      student: {
        full_name: 'Tran Minh A',
        phone: '0912345678',
        email: 'a@example.com',
        parent_name: 'Tran Van B',
        parent_phone: '0987654321',
      },
      course_code: 'STEAM-ROBOTICS-101',
      classroom_code: 'CLS-HN01-T7CN',
      tuition_fee: 8500000,
      paid_amount: 3000000,
      payment_method: 'VIETQR',
    }),
  });
  await wait(80);

  const stateBefore = await reqJson(baseUrl, '/api/demo/state');
  const card = stateBefore.body.data.approval_cards[0];
  assert.ok(card);

  const apr = await reqJson(baseUrl, '/api/v1/hub/telegram/simulate-approval', {
    method: 'POST',
    body: JSON.stringify({
      approval_request_id: card.approval_request_id,
      reference_code: card.reference_code,
      decision: 'APPROVED',
    }),
  });
  assert.equal(apr.status, 200);
  assert.equal(apr.body.code, 'APPROVAL_PROCESSED');
  assert.equal(apr.body.data.new_document_status, 'CONFIRMED');

  const enrAfter = await reqJson(baseUrl, '/api/v1/hub/enrollments/ENR-APR-01');
  assert.equal(enrAfter.body.data.status, 'CONFIRMED');

  const checkin = await reqJson(baseUrl, '/api/v1/hub/telegram/simulate-checkin', {
    method: 'POST',
    body: JSON.stringify({
      instructor_code: 'EMP-GV-012',
      classroom_code: 'CLS-HN01-T7CN',
      session_code: 'SES-20261212-01',
    }),
  });
  assert.equal(checkin.status, 200);
  assert.equal(checkin.body.code, 'CHECKIN_RECORDED');
  assert.ok(Array.isArray(checkin.body.data.assigned_assets));
});

test('TC-DEMO-06: HTML UI, flashsale burst helper, and reset', async (t) => {
  const { server, baseUrl } = await startServer();
  t.after(() => server.close());

  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.match(htmlText, /Omnichannel Hub/);
  assert.match(htmlText, /Flashsale BullMQ Burst/);

  const burst = await reqJson(baseUrl, '/api/demo/flashsale-burst', {
    method: 'POST',
    body: '{}',
  });
  assert.equal(burst.status, 202);
  assert.equal(burst.body.data.unique_jobs, 5);
  assert.equal(burst.body.data.deduplicated, 1);

  await wait(80);

  const reset = await reqJson(baseUrl, '/api/demo/reset', {
    method: 'POST',
    body: '{}',
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.data.enrollments.length, 0);
  assert.equal(reset.body.data.redis_keys.length, 0);
});

test('TC-DEMO-07: atomic JSON persistence survives server restart', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-demo-persist-'));
  const dataFilePath = path.join(tmpDir, 'state.json');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Server #1: mutate enrollment + approval + payment
  const s1 = await startServer({ persist: true, dataFilePath });
  const health1 = await reqJson(s1.baseUrl, '/health');
  assert.equal(health1.body.data.persistence.enabled, true);
  assert.equal(health1.body.data.persistence.file, path.resolve(dataFilePath));
  assert.equal(health1.body.data.persistence.last_saved_at, null);

  await reqJson(s1.baseUrl, '/api/v1/hub/enrollments', {
    method: 'POST',
    body: JSON.stringify({
      idempotency_key: 'ENR-PERSIST-01',
      source_channel: 'LANDING_PAGE_STEAM',
      student: {
        full_name: 'Nguyen Persistence',
        phone: '0912345678',
        email: 'persist@example.com',
        parent_name: 'Phu huynh P',
        parent_phone: '0987654321',
      },
      course_code: 'STEAM-ROBOTICS-101',
      classroom_code: 'CLS-HN01-T7CN',
      tuition_fee: 8500000,
      paid_amount: 3000000,
      payment_method: 'VIETQR',
    }),
  });
  await wait(80);

  const payPayload = {
    idempotency_key: 'PAY-PERSIST-01',
    transaction_ref: 'FT999988887777',
    order_name: 'SO-2026-01099',
    amount: 5500000,
    paid_at: '2026-12-12T08:00:00Z',
  };
  const pay1 = await reqJson(s1.baseUrl, '/api/v1/hub/webhooks/vietqr', {
    method: 'POST',
    body: JSON.stringify(payPayload),
  });
  assert.equal(pay1.status, 200);
  const paymentId = pay1.body.data.payment_id;

  const state1 = await reqJson(s1.baseUrl, '/api/demo/state');
  const savedAt1 = state1.body.data.persistence.last_saved_at;
  assert.ok(savedAt1);
  assert.ok(fs.existsSync(dataFilePath));
  assert.equal(fs.existsSync(`${dataFilePath}.tmp`), false);

  await new Promise((resolve) => s1.server.close(resolve));

  // Server #2: load from the same JSON file
  const s2 = await startServer({ persist: true, dataFilePath });
  t.after(() => new Promise((resolve) => s2.server.close(resolve)));

  const health2 = await reqJson(s2.baseUrl, '/health');
  assert.equal(health2.body.data.persistence.enabled, true);
  assert.equal(health2.body.data.persistence.last_saved_at, savedAt1);

  const state2 = await reqJson(s2.baseUrl, '/api/demo/state');
  assert.equal(state2.body.data.persistence.last_saved_at, savedAt1);
  assert.equal(state2.body.data.enrollments.length, 1);
  assert.equal(state2.body.data.enrollments[0].idempotency_key, 'ENR-PERSIST-01');
  assert.equal(state2.body.data.enrollments[0].status, 'PENDING_APPROVAL');
  assert.equal(state2.body.data.payments.length, 1);
  assert.equal(state2.body.data.approval_cards.length, 1);
  assert.equal(state2.body.data.counters.odooPaymentCalls, 1);

  // Replay payment after restart should hit persisted Redis cache (0 new Odoo calls)
  const replay2 = await reqJson(s2.baseUrl, '/api/v1/hub/webhooks/vietqr', {
    method: 'POST',
    body: JSON.stringify(payPayload),
  });
  assert.equal(replay2.status, 200);
  assert.equal(replay2.body.data.payment_id, paymentId);

  const stateAfterReplay = await reqJson(s2.baseUrl, '/api/demo/state');
  assert.equal(stateAfterReplay.body.data.counters.odooPaymentCalls, 1);
  assert.equal(stateAfterReplay.body.data.counters.duplicatePaymentReplays, 1);
});
