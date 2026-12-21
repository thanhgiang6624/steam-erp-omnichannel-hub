'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_PORT = Number(process.env.PORT || 3000);
const DEFAULT_INTERNAL_SECRET =
  (process.env.INTERNAL_SERVICE_SECRET || '').trim() || 'demo_internal_secret_2026';
const DEFAULT_CREDIT_LIMIT = 5000000;
const PAYMENT_LOCK_TTL_SECONDS = 60;
const PAYMENT_CACHE_TTL_SECONDS = 86400;
const ENROLLMENT_CACHE_TTL_SECONDS = 86400;
const APPROVAL_CONTEXT_TTL_SECONDS = 86400 * 7;

function nowIso() {
  return new Date().toISOString();
}

function envelopeSuccess(data, code, message) {
  return {
    success: true,
    code: code || 'SUCCESS',
    message: message || 'Thao tác thành công.',
    data,
    timestamp: nowIso(),
  };
}

function envelopeError(code, message, errors) {
  return {
    success: false,
    code,
    message,
    errors: errors || [{ detail: message }],
    timestamp: nowIso(),
  };
}

function timingSafeMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const a = Buffer.from(provided.trim(), 'utf8');
  const b = Buffer.from(expected.trim(), 'utf8');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function isValidIsoDate(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function formatVnd(amount) {
  return `${Number(amount || 0).toLocaleString('vi-VN')} VNĐ`;
}

function createDemoState(options = {}) {
  const internalSecret =
    (options.internalSecret || DEFAULT_INTERNAL_SECRET).trim();
  const queueDelayMs =
    typeof options.queueDelayMs === 'number' ? options.queueDelayMs : 450;

  return {
    internalSecret,
    queueDelayMs,
    redis: new Map(), // key -> { value, expiresAt }
    enrollments: new Map(), // idempotency_key -> record
    enrollmentOrder: [],
    payments: [],
    telegramInbox: [],
    approvalCards: new Map(), // approval_request_id -> card
    envelopeLogs: [],
    pendingTimers: new Set(),
    counters: {
      orderId: 1041,
      paymentId: 507,
      studentSeq: 88,
      approvalSeq: 54,
      mockMsgId: 99400,
      odooEnrollmentCalls: 0,
      odooPaymentCalls: 0,
      duplicateEnrollmentHits: 0,
      duplicatePaymentReplays: 0,
      conflict409Count: 0,
      upstreamFailureCount: 0,
      flashsaleBursts: 0,
    },
    upstreamFailEnabled: false,
    lastSavedAt: null,
  };
}

function serializeState(state) {
  const now = Date.now();
  const redisEntries = [];
  for (const [key, entry] of state.redis.entries()) {
    if (entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now) {
      redisEntries.push([key, { value: entry.value, expiresAt: entry.expiresAt }]);
    }
  }
  return {
    version: 1,
    last_saved_at: state.lastSavedAt || nowIso(),
    redis: redisEntries,
    enrollments: Array.from(state.enrollments.entries()),
    enrollmentOrder: Array.isArray(state.enrollmentOrder) ? [...state.enrollmentOrder] : [],
    payments: Array.isArray(state.payments) ? [...state.payments] : [],
    telegramInbox: Array.isArray(state.telegramInbox) ? [...state.telegramInbox] : [],
    approvalCards: Array.from(state.approvalCards.entries()),
    envelopeLogs: Array.isArray(state.envelopeLogs) ? [...state.envelopeLogs] : [],
    counters: { ...state.counters },
    upstreamFailEnabled: Boolean(state.upstreamFailEnabled),
  };
}

function loadStateFromFile(state, dataFilePath) {
  if (!dataFilePath || !fs.existsSync(dataFilePath)) {
    return false;
  }
  try {
    const raw = fs.readFileSync(dataFilePath, 'utf8');
    if (!raw || !raw.trim()) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return false;

    const now = Date.now();
    const redisMap = new Map();
    if (Array.isArray(parsed.redis)) {
      for (const pair of parsed.redis) {
        if (
          Array.isArray(pair) &&
          typeof pair[0] === 'string' &&
          pair[1] &&
          typeof pair[1].value === 'string' &&
          typeof pair[1].expiresAt === 'number' &&
          pair[1].expiresAt > now
        ) {
          redisMap.set(pair[0], { value: pair[1].value, expiresAt: pair[1].expiresAt });
        }
      }
    }

    const enrollmentsMap = new Map();
    if (Array.isArray(parsed.enrollments)) {
      for (const pair of parsed.enrollments) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1] === 'object') {
          enrollmentsMap.set(pair[0], pair[1]);
        }
      }
    }

    const approvalCardsMap = new Map();
    if (Array.isArray(parsed.approvalCards)) {
      for (const pair of parsed.approvalCards) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1] === 'object') {
          approvalCardsMap.set(pair[0], pair[1]);
        }
      }
    }

    state.redis = redisMap;
    state.enrollments = enrollmentsMap;
    state.enrollmentOrder = Array.isArray(parsed.enrollmentOrder)
      ? parsed.enrollmentOrder.filter((k) => typeof k === 'string')
      : [];
    state.payments = Array.isArray(parsed.payments) ? parsed.payments : [];
    state.telegramInbox = Array.isArray(parsed.telegramInbox) ? parsed.telegramInbox : [];
    state.approvalCards = approvalCardsMap;
    state.envelopeLogs = Array.isArray(parsed.envelopeLogs) ? parsed.envelopeLogs : [];
    if (parsed.counters && typeof parsed.counters === 'object') {
      state.counters = { ...state.counters, ...parsed.counters };
    }
    state.upstreamFailEnabled = Boolean(parsed.upstreamFailEnabled);
    state.lastSavedAt = typeof parsed.last_saved_at === 'string' ? parsed.last_saved_at : null;
    return true;
  } catch {
    return false;
  }
}

function saveStateAtomic(state, dataFilePath) {
  if (!dataFilePath) return null;
  const dir = path.dirname(dataFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const savedAt = nowIso();
  state.lastSavedAt = savedAt;
  const payload = serializeState(state);
  const tmpPath = `${dataFilePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, dataFilePath);
  return savedAt;
}

function purgeIfExpired(redis, key) {
  const entry = redis.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    redis.delete(key);
    return null;
  }
  return entry;
}

function redisSet(redis, key, value, ttlSeconds) {
  redis.set(key, {
    value: typeof value === 'string' ? value : JSON.stringify(value),
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

function redisSetNxEx(redis, key, value, ttlSeconds) {
  const existing = purgeIfExpired(redis, key);
  if (existing) {
    return false;
  }
  redisSet(redis, key, value, ttlSeconds);
  return true;
}

function redisGet(redis, key) {
  const entry = purgeIfExpired(redis, key);
  return entry ? entry.value : null;
}

function redisGetJson(redis, key) {
  const raw = redisGet(redis, key);
  if (!raw || raw === 'LOCKED') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function redisDel(redis, key) {
  return redis.delete(key);
}

function listRedisKeys(redis) {
  const now = Date.now();
  const rows = [];
  for (const [key, entry] of redis.entries()) {
    if (now >= entry.expiresAt) {
      redis.delete(key);
      continue;
    }
    const ttlSeconds = Math.max(0, Math.ceil((entry.expiresAt - now) / 1000));
    let preview = entry.value;
    if (preview.length > 160) {
      preview = `${preview.slice(0, 157)}...`;
    }
    rows.push({
      key,
      ttl_seconds: ttlSeconds,
      value_type: entry.value === 'LOCKED' ? 'LOCK' : 'JSON',
      value_preview: preview,
    });
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

function pushEnvelopeLog(state, method, endpoint, httpStatus, body, meta) {
  state.envelopeLogs.unshift({
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
    method,
    endpoint,
    http_status: httpStatus,
    code: body && body.code ? body.code : 'UNKNOWN',
    success: Boolean(body && body.success),
    meta: meta || '',
    body,
    timestamp: nowIso(),
  });
  if (state.envelopeLogs.length > 40) {
    state.envelopeLogs.length = 40;
  }
}

function nextMsgId(state) {
  state.counters.mockMsgId += 1;
  return state.counters.mockMsgId;
}

function sendJson(res, statusCode, payload, state, method, endpoint, meta) {
  if (state && endpoint && (endpoint.startsWith('/api/v1/hub') || endpoint === '/health')) {
    pushEnvelopeLog(state, method, endpoint, statusCode, payload, meta);
  }
  const serialized = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(serialized),
    'Cache-Control': 'no-store',
  });
  res.end(serialized);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function validateEnrollmentDto(body) {
  const errors = [];
  if (!isNonEmptyString(body.idempotency_key)) {
    errors.push({ field: 'idempotency_key', detail: 'idempotency_key should not be empty' });
  }
  if (!isNonEmptyString(body.source_channel)) {
    errors.push({ field: 'source_channel', detail: 'source_channel should not be empty' });
  }
  const student = body.student || {};
  if (!isNonEmptyString(student.full_name)) {
    errors.push({ field: 'student.full_name', detail: 'full_name should not be empty' });
  }
  if (!isNonEmptyString(student.phone)) {
    errors.push({ field: 'student.phone', detail: 'phone should not be empty' });
  }
  if (!isValidEmail(student.email)) {
    errors.push({ field: 'student.email', detail: 'email must be an email' });
  }
  if (!isNonEmptyString(student.parent_name)) {
    errors.push({ field: 'student.parent_name', detail: 'parent_name should not be empty' });
  }
  if (!isNonEmptyString(student.parent_phone)) {
    errors.push({ field: 'student.parent_phone', detail: 'parent_phone should not be empty' });
  }
  if (!isNonEmptyString(body.course_code)) {
    errors.push({ field: 'course_code', detail: 'course_code should not be empty' });
  }
  if (!isNonEmptyString(body.classroom_code)) {
    errors.push({ field: 'classroom_code', detail: 'classroom_code should not be empty' });
  }
  if (typeof body.tuition_fee !== 'number' || Number.isNaN(body.tuition_fee) || body.tuition_fee < 0) {
    errors.push({ field: 'tuition_fee', detail: 'tuition_fee must be a number >= 0' });
  }
  if (typeof body.paid_amount !== 'number' || Number.isNaN(body.paid_amount) || body.paid_amount < 0) {
    errors.push({ field: 'paid_amount', detail: 'paid_amount must be a number >= 0' });
  }
  if (!isNonEmptyString(body.payment_method)) {
    errors.push({ field: 'payment_method', detail: 'payment_method should not be empty' });
  }
  return errors;
}

function validatePaymentDto(body) {
  const errors = [];
  if (!isNonEmptyString(body.idempotency_key)) {
    errors.push({ field: 'idempotency_key', detail: 'idempotency_key should not be empty' });
  }
  if (!isNonEmptyString(body.transaction_ref)) {
    errors.push({ field: 'transaction_ref', detail: 'transaction_ref should not be empty' });
  }
  if (!isNonEmptyString(body.order_name)) {
    errors.push({ field: 'order_name', detail: 'order_name should not be empty' });
  }
  if (typeof body.amount !== 'number' || Number.isNaN(body.amount) || body.amount < 1) {
    errors.push({ field: 'amount', detail: 'amount must be a number >= 1' });
  }
  if (!isValidIsoDate(body.paid_at)) {
    errors.push({ field: 'paid_at', detail: 'paid_at must be a valid ISO 8601 date string' });
  }
  return errors;
}

function pushTelegramMessage(state, item) {
  const msg = {
    telegram_message_id: nextMsgId(state),
    mode: 'MOCK',
    created_at: nowIso(),
    ...item,
  };
  state.telegramInbox.unshift(msg);
  if (state.telegramInbox.length > 50) {
    state.telegramInbox.length = 50;
  }
  return msg;
}

function processEnrollmentJob(state, dto) {
  const cacheKey = `enrollment:status:${dto.idempotency_key}`;
  state.counters.odooEnrollmentCalls += 1;
  state.counters.orderId += 1;
  state.counters.studentSeq += 1;

  const orderId = state.counters.orderId;
  const orderName = `SO-2026-0${orderId}`;
  const studentCode = `STU-0${String(state.counters.studentSeq).padStart(3, '0')}`;
  const requestedDebt = Math.max(0, Number(dto.tuition_fee) - Number(dto.paid_amount));
  const exceedsLimit = requestedDebt > DEFAULT_CREDIT_LIMIT;

  let cached;
  if (exceedsLimit) {
    state.counters.approvalSeq += 1;
    const approvalRequestId = `APR-2026-00${state.counters.approvalSeq}`;
    const approveCallback = `APR:APPROVED:${approvalRequestId}`;
    const rejectCallback = `APR:REJECTED:${approvalRequestId}`;

    redisSet(
      state.redis,
      `tg:approval:${approvalRequestId}`,
      {
        approval_request_id: approvalRequestId,
        approval_type: 'TUITION_CREDIT_LIMIT',
        reference_code: orderName,
        idempotency_key: dto.idempotency_key,
      },
      APPROVAL_CONTEXT_TTL_SECONDS,
    );

    const cardText = [
      '🔔 YÊU CẦU PHÊ DUYỆT HẠN MỨC NỢ HỌC PHÍ (BR-01)',
      `• Mã yêu cầu: ${approvalRequestId}`,
      `• Chứng từ: ${orderName}`,
      `• Mã học viên: ${studentCode}`,
      `• Học viên: ${dto.student.full_name}`,
      `• Công nợ đề xuất: ${formatVnd(requestedDebt)}`,
      `• Hạn mức mặc định: ${formatVnd(DEFAULT_CREDIT_LIMIT)}`,
    ].join('\n');

    const tgMsg = pushTelegramMessage(state, {
      channel: 'MANAGER',
      category: 'APPROVAL_BR01',
      title: 'Yêu cầu Phê duyệt Hạn mức Nợ (BR-01)',
      text: cardText,
      approval_request_id: approvalRequestId,
      reference_code: orderName,
      idempotency_key: dto.idempotency_key,
      decision: null,
      buttons: [
        { label: '✅ Phê duyệt', callback_data: approveCallback, decision: 'APPROVED' },
        { label: '❌ Từ chối', callback_data: rejectCallback, decision: 'REJECTED' },
      ],
    });

    state.approvalCards.set(approvalRequestId, {
      approval_request_id: approvalRequestId,
      reference_code: orderName,
      idempotency_key: dto.idempotency_key,
      student_name: dto.student.full_name,
      requested_debt: requestedDebt,
      credit_limit: DEFAULT_CREDIT_LIMIT,
      status: 'PENDING',
      telegram_message_id: tgMsg.telegram_message_id,
    });

    cached = {
      idempotency_key: dto.idempotency_key,
      job_id: dto.idempotency_key,
      status: 'PENDING_APPROVAL',
      odoo_code: 'PENDING_CREDIT_APPROVAL',
      odoo_message: 'Công nợ vượt hạn mức 5,000,000 VND. Đang chờ Quản lý phê duyệt qua Telegram.',
      data: {
        order_id: orderId,
        order_name: orderName,
        student_code: studentCode,
        requested_debt: requestedDebt,
        credit_limit: DEFAULT_CREDIT_LIMIT,
        status: 'PENDING_APPROVAL',
        approval_request_id: approvalRequestId,
      },
      telegram_message_id: tgMsg.telegram_message_id,
      updated_at: nowIso(),
    };
  } else {
    cached = {
      idempotency_key: dto.idempotency_key,
      job_id: dto.idempotency_key,
      status: 'CONFIRMED',
      odoo_code: 'ENROLLMENT_CONFIRMED',
      odoo_message: 'Xác nhận giữ chỗ khóa học thành công.',
      data: {
        order_id: orderId,
        order_name: orderName,
        student_code: studentCode,
        requested_debt: requestedDebt,
        credit_limit: DEFAULT_CREDIT_LIMIT,
        status: 'CONFIRMED',
      },
      updated_at: nowIso(),
    };
  }

  redisSet(state.redis, cacheKey, cached, ENROLLMENT_CACHE_TTL_SECONDS);
  const existingRecord = state.enrollments.get(dto.idempotency_key) || {};
  state.enrollments.set(dto.idempotency_key, {
    ...existingRecord,
    ...cached,
    student_name: dto.student.full_name,
    course_code: dto.course_code,
    classroom_code: dto.classroom_code,
    tuition_fee: dto.tuition_fee,
    paid_amount: dto.paid_amount,
    requested_debt: requestedDebt,
    payment_method: dto.payment_method,
  });
}

function enqueueSingleEnrollment(state, dto, onAfterProcess) {
  const cacheKey = `enrollment:status:${dto.idempotency_key}`;
  const existing = redisGetJson(state.redis, cacheKey);

  if (existing && existing.status !== 'FAILED') {
    state.counters.duplicateEnrollmentHits += 1;
    const record = state.enrollments.get(dto.idempotency_key);
    if (record) {
      record.dedup_hits = (record.dedup_hits || 0) + 1;
    }
    return {
      deduplicated: true,
      payload: envelopeSuccess(
        {
          idempotency_key: dto.idempotency_key,
          job_id: existing.job_id || dto.idempotency_key,
          status: existing.status,
        },
        'ENROLLMENT_QUEUED',
        'Đơn đăng ký đã được tiếp nhận trước đó và đang trong trạng thái xử lý.',
      ),
    };
  }

  const requestedDebt = Math.max(0, Number(dto.tuition_fee) - Number(dto.paid_amount));
  const initialStatus = {
    idempotency_key: dto.idempotency_key,
    job_id: dto.idempotency_key,
    status: 'QUEUED',
    updated_at: nowIso(),
  };

  redisSet(state.redis, cacheKey, initialStatus, ENROLLMENT_CACHE_TTL_SECONDS);
  state.enrollments.set(dto.idempotency_key, {
    ...initialStatus,
    student_name: dto.student.full_name,
    course_code: dto.course_code,
    classroom_code: dto.classroom_code,
    tuition_fee: dto.tuition_fee,
    paid_amount: dto.paid_amount,
    requested_debt: requestedDebt,
    payment_method: dto.payment_method,
    dedup_hits: 0,
    attempts: 3,
    backoff_delay_ms: 2000,
  });
  if (!state.enrollmentOrder.includes(dto.idempotency_key)) {
    state.enrollmentOrder.unshift(dto.idempotency_key);
  }

  const timer = setTimeout(() => {
    state.pendingTimers.delete(timer);
    processEnrollmentJob(state, dto);
    if (typeof onAfterProcess === 'function') {
      onAfterProcess();
    }
  }, state.queueDelayMs);
  state.pendingTimers.add(timer);

  return {
    deduplicated: false,
    payload: envelopeSuccess(
      {
        idempotency_key: dto.idempotency_key,
        job_id: dto.idempotency_key,
        status: 'QUEUED',
      },
      'ENROLLMENT_QUEUED',
      'Đơn đăng ký khóa học đã được đưa vào hàng đợi xử lý.',
    ),
  };
}

function handleInternalAuth(req, state) {
  const header = req.headers['x-internal-api-key'];
  const provided = Array.isArray(header) ? header[0] : header;
  if (!state.internalSecret) {
    return {
      ok: false,
      payload: envelopeError(
        'ERR_SERVICE_SECRET_NOT_CONFIGURED',
        'Internal service secret is not configured on the server.',
      ),
    };
  }
  if (!provided || !timingSafeMatch(provided, state.internalSecret)) {
    return {
      ok: false,
      payload: envelopeError(
        'ERR_UNAUTHORIZED',
        'Header X-Internal-Api-Key không hợp lệ hoặc bị thiếu.',
      ),
    };
  }
  return { ok: true };
}

function formatApDiscrepancyMessage(dto) {
  const discrepancyCount = Array.isArray(dto.discrepancies) ? dto.discrepancies.length : 0;
  const detailText = dto.summary || dto.message;
  return [
    '🚨 CẢNH BÁO SAI LỆCH ĐỐI SOÁT 3 CHIỀU (AP - BR-04)',
    `• Mã cảnh báo: ${dto.alert_id}`,
    dto.reconciliation_id ? `• Mã đối soát: ${dto.reconciliation_id}` : null,
    dto.po_number ? `• Đơn mua hàng (PO): ${dto.po_number}` : null,
    dto.supplier_invoice_number ? `• Số Hóa đơn NCC: ${dto.supplier_invoice_number}` : null,
    dto.vendor_name ? `• Nhà cung cấp: ${dto.vendor_name}` : null,
    detailText ? `• Chi tiết: ${detailText}` : null,
    `• Số dòng sai lệch: ${discrepancyCount}`,
    discrepancyCount > 0 ? `• Dữ liệu: ${JSON.stringify(dto.discrepancies)}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

function formatAmsMessage(dto) {
  return [
    '🛠️ CẢNH BÁO BẢO TRÌ THIẾT BỊ (AMS)',
    `• Mã cảnh báo: ${dto.alert_id}`,
    `• Thiết bị: ${dto.asset_name || dto.asset_code || 'N/A'} (${dto.asset_code || 'N/A'})`,
    `• Cơ sở: ${dto.branch_name || 'N/A'}`,
    `• Loại bảo trì: ${dto.maintenance_type || 'PREVENTIVE_CYCLE'}`,
    `• Hạn bảo trì: ${dto.due_date || 'N/A'}`,
    `• Số giờ sử dụng: ${dto.usage_hours ?? 'N/A'} giờ`,
  ].join('\n');
}

function createSnapshot(state, persistenceInfo) {
  const enrollments = state.enrollmentOrder
    .map((key) => state.enrollments.get(key))
    .filter(Boolean);
  return {
    service: 'omnichannel-hub-demo',
    mode: 'MOCK_MODE (Zero-Dependency Standalone)',
    credit_limit_vnd: DEFAULT_CREDIT_LIMIT,
    api_key_hint: state.internalSecret,
    upstream_fail_enabled: state.upstreamFailEnabled,
    counters: { ...state.counters },
    enrollments,
    payments: state.payments.slice(0, 30),
    redis_keys: listRedisKeys(state.redis),
    telegram_inbox: state.telegramInbox.slice(0, 30),
    approval_cards: Array.from(state.approvalCards.values()).reverse(),
    envelope_logs: state.envelopeLogs.slice(0, 30),
    persistence: persistenceInfo || {
      enabled: false,
      file: null,
      last_saved_at: state.lastSavedAt || null,
    },
  };
}

function createDemoServer(options = {}) {
  const state = createDemoState(options);
  const persist = Boolean(options.persist);
  const dataFilePath = persist && options.dataFilePath ? path.resolve(options.dataFilePath) : null;
  const htmlPath = path.join(__dirname, 'index.html');

  if (persist && dataFilePath) {
    loadStateFromFile(state, dataFilePath);
  }

  function getPersistenceInfo() {
    return {
      enabled: persist,
      file: dataFilePath,
      last_saved_at: state.lastSavedAt || null,
    };
  }

  function persistState() {
    if (!persist || !dataFilePath) return;
    try {
      saveStateAtomic(state, dataFilePath);
    } catch (err) {
      console.error(`[Persistence] Failed to save state to ${dataFilePath}:`, err && err.message ? err.message : err);
    }
  }

  function clearAllTimers() {
    for (const timer of state.pendingTimers) {
      clearTimeout(timer);
    }
    state.pendingTimers.clear();
  }

  function resetState() {
    clearAllTimers();
    const fresh = createDemoState({
      internalSecret: state.internalSecret,
      queueDelayMs: state.queueDelayMs,
    });
    Object.assign(state, fresh);
    persistState();
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    try {
      // Static UI
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = fs.readFileSync(htmlPath, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // 1. GET /health
      if (method === 'GET' && pathname === '/health') {
        sendJson(
          res,
          200,
          envelopeSuccess(
            {
              service: 'omnichannel-hub',
              status: 'UP',
              redis: 'CONNECTED',
              persistence: getPersistenceInfo(),
            },
            'HEALTHY',
            'Omnichannel Hub đang hoạt động bình thường (Standalone Demo Mode).',
          ),
          state,
          method,
          pathname,
          'Simulated Redis PING -> PONG',
        );
        return;
      }

      // Demo helpers
      if (method === 'GET' && pathname === '/api/demo/state') {
        sendJson(
          res,
          200,
          envelopeSuccess(createSnapshot(state, getPersistenceInfo()), 'DEMO_STATE', 'OK'),
          null,
          method,
          pathname,
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/demo/reset') {
        resetState();
        sendJson(
          res,
          200,
          envelopeSuccess(
            createSnapshot(state, getPersistenceInfo()),
            'DEMO_RESET',
            'Đã xóa toàn bộ trạng thái mô phỏng.',
          ),
          null,
          method,
          pathname,
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/demo/webhooks/simulate-in-flight') {
        const body = await readJsonBody(req);
        const key = isNonEmptyString(body.idempotency_key)
          ? body.idempotency_key.trim()
          : 'PAY-CONCURRENT-01';
        const redisKey = `idempotency:payment:${key}`;
        redisSet(state.redis, redisKey, 'LOCKED', PAYMENT_LOCK_TTL_SECONDS);
        persistState();
        sendJson(
          res,
          200,
          envelopeSuccess(
            { redis_key: redisKey, value: 'LOCKED', ttl_seconds: PAYMENT_LOCK_TTL_SECONDS },
            'LOCK_SIMULATED',
            `Đã giả lập khóa đồng thời LOCKED cho '${key}' (TTL 60s).`,
          ),
          null,
          method,
          pathname,
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/demo/webhooks/toggle-upstream-fail') {
        const body = await readJsonBody(req);
        state.upstreamFailEnabled =
          typeof body.enabled === 'boolean' ? body.enabled : !state.upstreamFailEnabled;
        persistState();
        sendJson(
          res,
          200,
          envelopeSuccess(
            { upstream_fail_enabled: state.upstreamFailEnabled },
            'UPSTREAM_FAIL_UPDATED',
            state.upstreamFailEnabled
              ? 'Đã bật mô phỏng lỗi Odoo 502 (khóa Redis sẽ bị DEL để cho phép retry).'
              : 'Đã tắt mô phỏng lỗi Odoo 502.',
          ),
          null,
          method,
          pathname,
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/demo/flashsale-burst') {
        state.counters.flashsaleBursts += 1;
        const burstId = state.counters.flashsaleBursts;
        const samples = [
          { name: 'Nguyễn Minh Khôi', course: 'STEAM-ROBOTICS-101', fee: 8500000, paid: 3000000, method: 'VIETQR' },
          { name: 'Trần Bảo An', course: 'AI-JUNIOR-201', fee: 4500000, paid: 4500000, method: 'MOMO' },
          { name: 'Lê Gia Huy', course: 'IOT-MAKER-102', fee: 9200000, paid: 2500000, method: 'VIETQR' },
          { name: 'Phạm Khánh Vy', course: 'SCRATCH-PRO-100', fee: 3900000, paid: 1000000, method: 'VIETQR' },
          { name: 'Võ Đức Anh', course: 'DRONE-LAB-301', fee: 6000000, paid: 3000000, method: 'MOMO' },
        ];
        const results = samples.map((s, idx) => {
          const key = `ENR-BURST-${burstId}-0${idx + 1}`;
          const resItem = enqueueSingleEnrollment(state, {
            idempotency_key: key,
            source_channel: 'LANDING_PAGE_FLASHSALE',
            student: {
              full_name: s.name,
              phone: `09120000${idx}1`,
              email: `student${burstId}${idx}@example.com`,
              parent_name: `Phụ huynh ${s.name}`,
              parent_phone: `09880000${idx}1`,
            },
            course_code: s.course,
            classroom_code: 'CLS-HN01-T7CN',
            tuition_fee: s.fee,
            paid_amount: s.paid,
            payment_method: s.method,
          }, persistState);
          return { idempotency_key: key, deduplicated: resItem.deduplicated, status: resItem.payload.data.status };
        });
        // Intentional duplicate of item #1 to prove BullMQ/Redis dedup
        const dupKey = `ENR-BURST-${burstId}-01`;
        const dupRes = enqueueSingleEnrollment(state, {
          idempotency_key: dupKey,
          source_channel: 'LANDING_PAGE_FLASHSALE',
          student: {
            full_name: samples[0].name,
            phone: '0912000001',
            email: `student${burstId}0@example.com`,
            parent_name: `Phụ huynh ${samples[0].name}`,
            parent_phone: '0988000001',
          },
          course_code: samples[0].course,
          classroom_code: 'CLS-HN01-T7CN',
          tuition_fee: samples[0].fee,
          paid_amount: samples[0].paid,
          payment_method: samples[0].method,
        }, persistState);
        results.push({ idempotency_key: dupKey, deduplicated: dupRes.deduplicated, status: dupRes.payload.data.status });

        sendJson(
          res,
          202,
          envelopeSuccess(
            { burst_id: burstId, total_requests: 6, unique_jobs: 5, deduplicated: 1, results },
            'FLASHSALE_BURST_QUEUED',
            'Đã bắn 5 đơn đăng ký Flashsale + 1 đơn trùng lặp để kiểm chứng BullMQ deduplication.',
          ),
          state,
          method,
          '/api/v1/hub/enrollments',
          'Flashsale 5x burst + 1 duplicate',
        );
        persistState();
        return;
      }

      // 2. POST /api/v1/hub/enrollments
      if (method === 'POST' && pathname === '/api/v1/hub/enrollments') {
        const body = await readJsonBody(req);
        const validationErrors = validateEnrollmentDto(body);
        if (validationErrors.length > 0) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Dữ liệu đầu vào không hợp lệ.', validationErrors),
            state,
            method,
            pathname,
          );
          return;
        }
        const { deduplicated, payload } = enqueueSingleEnrollment(state, body, persistState);
        sendJson(
          res,
          202,
          payload,
          state,
          method,
          pathname,
          deduplicated ? 'Redis Dedup Hit (no duplicate job)' : 'BullMQ Enqueued (attempts=3, exp=2000ms)',
        );
        persistState();
        return;
      }

      // 3. GET /api/v1/hub/enrollments/:idempotencyKey
      if (method === 'GET' && pathname.startsWith('/api/v1/hub/enrollments/')) {
        const key = decodeURIComponent(pathname.slice('/api/v1/hub/enrollments/'.length));
        const cached = redisGetJson(state.redis, `enrollment:status:${key}`);
        if (!cached) {
          sendJson(
            res,
            404,
            envelopeError(
              'ERR_ENROLLMENT_NOT_FOUND',
              `Không tìm thấy thông tin đăng ký với idempotency_key '${key}'.`,
            ),
            state,
            method,
            pathname,
          );
          return;
        }
        sendJson(
          res,
          200,
          envelopeSuccess(
            cached,
            cached.odoo_code || 'SUCCESS',
            cached.odoo_message || 'Lấy trạng thái xử lý đơn đăng ký thành công.',
          ),
          state,
          method,
          pathname,
        );
        return;
      }

      // 4-6. POST /api/v1/hub/webhooks/{payment,vietqr,momo}
      if (
        method === 'POST' &&
        (pathname === '/api/v1/hub/webhooks/payment' ||
          pathname === '/api/v1/hub/webhooks/vietqr' ||
          pathname === '/api/v1/hub/webhooks/momo')
      ) {
        const body = await readJsonBody(req);
        const validationErrors = validatePaymentDto(body);
        if (validationErrors.length > 0) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Dữ liệu đầu vào không hợp lệ.', validationErrors),
            state,
            method,
            pathname,
          );
          return;
        }

        const forcedGateway =
          pathname.endsWith('/vietqr')
            ? body.gateway || 'VIETQR'
            : pathname.endsWith('/momo')
              ? body.gateway || 'MOMO'
              : undefined;
        const gateway = (forcedGateway || body.gateway || '').trim();
        if (!gateway) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Trường gateway là bắt buộc.', [
              { field: 'gateway', detail: 'gateway should not be empty' },
            ]),
            state,
            method,
            pathname,
          );
          return;
        }

        const redisKey = `idempotency:payment:${body.idempotency_key}`;
        const lockAcquired = redisSetNxEx(state.redis, redisKey, 'LOCKED', PAYMENT_LOCK_TTL_SECONDS);

        if (!lockAcquired) {
          const rawValue = redisGet(state.redis, redisKey);
          if (rawValue === 'LOCKED' || rawValue === null) {
            state.counters.conflict409Count += 1;
            state.payments.unshift({
              idempotency_key: body.idempotency_key,
              gateway,
              order_name: body.order_name,
              amount: body.amount,
              outcome: 'CONFLICT_409',
              odoo_called: false,
              timestamp: nowIso(),
            });
            sendJson(
              res,
              409,
              envelopeError(
                'ERR_PAYMENT_IN_PROGRESS',
                `Giao dịch với idempotency_key '${body.idempotency_key}' đang được xử lý.`,
                [{ field: 'idempotency_key', detail: 'Concurrent duplicate request while payment lock is active' }],
              ),
              state,
              method,
              pathname,
              'Redis lock active (LOCKED)',
            );
            persistState();
            return;
          }

          state.counters.duplicatePaymentReplays += 1;
          const cachedEnvelope = JSON.parse(rawValue);
          state.payments.unshift({
            idempotency_key: body.idempotency_key,
            gateway,
            order_name: body.order_name,
            amount: body.amount,
            payment_id: cachedEnvelope.data && cachedEnvelope.data.payment_id,
            outcome: 'CACHED_REPLAY_200',
            odoo_called: false,
            timestamp: nowIso(),
          });
          sendJson(
            res,
            200,
            cachedEnvelope,
            state,
            method,
            pathname,
            '24h Redis Cache Replay (0 Odoo calls)',
          );
          persistState();
          return;
        }

        // First-time request acquired lock
        if (state.upstreamFailEnabled) {
          redisDel(state.redis, redisKey);
          state.counters.upstreamFailureCount += 1;
          state.payments.unshift({
            idempotency_key: body.idempotency_key,
            gateway,
            order_name: body.order_name,
            amount: body.amount,
            outcome: 'UPSTREAM_502_LOCK_RELEASED',
            odoo_called: true,
            timestamp: nowIso(),
          });
          sendJson(
            res,
            502,
            envelopeError(
              'ERR_ODOO_UNAVAILABLE',
              'Không thể kết nối tới Odoo Core (mô phỏng lỗi 502). Đã giải phóng khóa Redis bằng DEL.',
            ),
            state,
            method,
            pathname,
            'DEL lock released for safe retry (BUG-HUB-03 fix)',
          );
          persistState();
          return;
        }

        state.counters.odooPaymentCalls += 1;
        state.counters.paymentId += 1;
        const resultEnvelope = envelopeSuccess(
          {
            order_name: body.order_name,
            payment_id: state.counters.paymentId,
            gateway,
            amount: body.amount,
            remaining_debt: 0,
            order_status: 'PAID_FULL',
            einvoice_triggered: true,
          },
          'PAYMENT_RECORDED',
          'Ghi nhận thanh toán thành công.',
        );
        redisSet(state.redis, redisKey, resultEnvelope, PAYMENT_CACHE_TTL_SECONDS);
        state.payments.unshift({
          idempotency_key: body.idempotency_key,
          gateway,
          order_name: body.order_name,
          amount: body.amount,
          payment_id: state.counters.paymentId,
          outcome: 'RECORDED_FIRST_TIME_200',
          odoo_called: true,
          timestamp: nowIso(),
        });
        sendJson(
          res,
          200,
          resultEnvelope,
          state,
          method,
          pathname,
          'SET NX EX 60 -> Odoo -> Cached 24h',
        );
        persistState();
        return;
      }

      // 7. POST /api/v1/hub/notifications/asset-maintenance
      if (method === 'POST' && pathname === '/api/v1/hub/notifications/asset-maintenance') {
        const auth = handleInternalAuth(req, state);
        if (!auth.ok) {
          sendJson(res, 401, auth.payload, state, method, pathname, 'timingSafeEqual rejected');
          return;
        }
        const body = await readJsonBody(req);
        if (!isNonEmptyString(body.alert_id)) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Dữ liệu đầu vào không hợp lệ.', [
              { field: 'alert_id', detail: 'alert_id should not be empty' },
            ]),
            state,
            method,
            pathname,
          );
          return;
        }
        const isApDiscrepancy =
          body.maintenance_type === 'AP_RECONCILIATION_DISCREPANCY' ||
          Boolean(body.reconciliation_id || body.po_number || (Array.isArray(body.discrepancies) && body.discrepancies.length > 0));
        const formatted = isApDiscrepancy ? formatApDiscrepancyMessage(body) : formatAmsMessage(body);
        const tgMsg = pushTelegramMessage(state, {
          channel: isApDiscrepancy ? 'MANAGER' : 'TECH',
          category: isApDiscrepancy ? 'AP_DISCREPANCY_BR04' : 'AMS_MAINTENANCE',
          title: isApDiscrepancy ? 'Cảnh báo Sai lệch AP (BR-04)' : 'Cảnh báo Bảo trì Thiết bị (AMS)',
          alert_id: body.alert_id,
          text: formatted,
          preserved_message: body.message || null,
          preserved_summary: body.summary || null,
        });
        sendJson(
          res,
          200,
          envelopeSuccess(
            {
              alert_id: body.alert_id,
              telegram_message_id: tgMsg.telegram_message_id,
              routed_channel: tgMsg.channel,
              rendered_text: formatted,
            },
            'NOTIFICATION_DISPATCHED',
            isApDiscrepancy
              ? 'Đã gửi cảnh báo sai lệch đối soát 3 chiều tới nhóm Telegram Kế toán.'
              : 'Đã gửi cảnh báo bảo trì tới nhóm Telegram Kỹ thuật & Vận hành.',
          ),
          state,
          method,
          pathname,
          isApDiscrepancy ? 'BR-04 Manager Chat (preserves message & summary)' : 'AMS Tech Chat',
        );
        persistState();
        return;
      }

      // 8. POST /api/v1/hub/notifications/ap-discrepancy
      if (method === 'POST' && pathname === '/api/v1/hub/notifications/ap-discrepancy') {
        const auth = handleInternalAuth(req, state);
        if (!auth.ok) {
          sendJson(res, 401, auth.payload, state, method, pathname, 'timingSafeEqual rejected');
          return;
        }
        const body = await readJsonBody(req);
        const errs = [];
        if (!isNonEmptyString(body.reconciliation_id)) {
          errs.push({ field: 'reconciliation_id', detail: 'reconciliation_id should not be empty' });
        }
        if (!isNonEmptyString(body.po_number)) {
          errs.push({ field: 'po_number', detail: 'po_number should not be empty' });
        }
        if (!isNonEmptyString(body.supplier_invoice_number)) {
          errs.push({ field: 'supplier_invoice_number', detail: 'supplier_invoice_number should not be empty' });
        }
        if (errs.length > 0) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Dữ liệu đầu vào không hợp lệ.', errs),
            state,
            method,
            pathname,
          );
          return;
        }
        // Faithfully mirrors NotificationController.dispatchApDiscrepancyAlert (RISK-01: maps summary, not message)
        const normalized = {
          alert_id: body.alert_id || `AP-${body.reconciliation_id}`,
          maintenance_type: 'AP_RECONCILIATION_DISCREPANCY',
          reconciliation_id: body.reconciliation_id,
          po_number: body.po_number,
          supplier_invoice_number: body.supplier_invoice_number,
          vendor_name: body.vendor_name,
          severity: body.severity || 'HIGH',
          summary: body.summary,
          discrepancies: body.discrepancies,
        };
        const formatted = formatApDiscrepancyMessage(normalized);
        const tgMsg = pushTelegramMessage(state, {
          channel: 'MANAGER',
          category: 'AP_DISCREPANCY_BR04',
          title: 'Cảnh báo Sai lệch AP (BR-04 /ap-discrepancy)',
          alert_id: normalized.alert_id,
          text: formatted,
          preserved_summary: normalized.summary || null,
          dropped_message_note:
            body.message && !body.summary
              ? 'RISK-01: /ap-discrepancy maps summary only (use summary or /asset-maintenance)'
              : null,
        });
        sendJson(
          res,
          200,
          envelopeSuccess(
            {
              alert_id: normalized.alert_id,
              telegram_message_id: tgMsg.telegram_message_id,
              routed_channel: 'MANAGER',
              rendered_text: formatted,
            },
            'NOTIFICATION_DISPATCHED',
            'Đã gửi cảnh báo sai lệch đối soát 3 chiều tới nhóm Telegram Kế toán.',
          ),
          state,
          method,
          pathname,
          'BR-04 Dedicated Endpoint (summary forwarded)',
        );
        persistState();
        return;
      }

      // 9. POST /api/v1/hub/telegram/simulate-approval
      if (method === 'POST' && pathname === '/api/v1/hub/telegram/simulate-approval') {
        const body = await readJsonBody(req);
        const errs = [];
        if (!isNonEmptyString(body.approval_request_id)) {
          errs.push({ field: 'approval_request_id', detail: 'approval_request_id should not be empty' });
        }
        if (!isNonEmptyString(body.reference_code)) {
          errs.push({ field: 'reference_code', detail: 'reference_code should not be empty' });
        }
        if (body.decision !== 'APPROVED' && body.decision !== 'REJECTED') {
          errs.push({ field: 'decision', detail: 'decision must be one of APPROVED, REJECTED' });
        }
        if (errs.length > 0) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Dữ liệu đầu vào không hợp lệ.', errs),
            state,
            method,
            pathname,
          );
          return;
        }

        const storedContext = redisGetJson(state.redis, `tg:approval:${body.approval_request_id}`);
        const newStatus = body.decision === 'APPROVED' ? 'CONFIRMED' : 'REJECTED';

        const card = state.approvalCards.get(body.approval_request_id);
        if (card) {
          card.status = newStatus;
          card.decision = body.decision;
          card.decided_at = nowIso();
        }
        for (const msg of state.telegramInbox) {
          if (msg.approval_request_id === body.approval_request_id) {
            msg.decision = body.decision;
            msg.new_document_status = newStatus;
          }
        }
        const linkedKey = (storedContext && storedContext.idempotency_key) || (card && card.idempotency_key);
        if (linkedKey && state.enrollments.has(linkedKey)) {
          const enr = state.enrollments.get(linkedKey);
          enr.status = newStatus;
          enr.odoo_code = 'APPROVAL_PROCESSED';
          enr.updated_at = nowIso();
          redisSet(state.redis, `enrollment:status:${linkedKey}`, enr, ENROLLMENT_CACHE_TTL_SECONDS);
        }

        pushTelegramMessage(state, {
          channel: 'MANAGER',
          category: 'APPROVAL_RESULT',
          title: `Kết quả Phê duyệt [${body.approval_request_id}]`,
          text: `✅ Kết quả phê duyệt [${body.approval_request_id}]: ${body.decision} -> Trạng thái chứng từ: ${newStatus}`,
        });

        sendJson(
          res,
          200,
          envelopeSuccess(
            {
              approval_request_id: body.approval_request_id,
              approval_type: body.approval_type || (storedContext && storedContext.approval_type) || 'TUITION_CREDIT_LIMIT',
              reference_code: body.reference_code || (storedContext && storedContext.reference_code) || body.approval_request_id,
              decision: body.decision,
              new_document_status: newStatus,
            },
            'APPROVAL_PROCESSED',
            'Phê duyệt chứng từ thành công.',
          ),
          state,
          method,
          pathname,
          `Context lookup tg:approval:${body.approval_request_id}`,
        );
        persistState();
        return;
      }

      // 10. POST /api/v1/hub/telegram/simulate-checkin
      if (method === 'POST' && pathname === '/api/v1/hub/telegram/simulate-checkin') {
        const body = await readJsonBody(req);
        const errs = [];
        if (!isNonEmptyString(body.instructor_code)) {
          errs.push({ field: 'instructor_code', detail: 'instructor_code should not be empty' });
        }
        if (!isNonEmptyString(body.classroom_code)) {
          errs.push({ field: 'classroom_code', detail: 'classroom_code should not be empty' });
        }
        if (!isNonEmptyString(body.session_code)) {
          errs.push({ field: 'session_code', detail: 'session_code should not be empty' });
        }
        if (errs.length > 0) {
          sendJson(
            res,
            400,
            envelopeError('ERR_VALIDATION_FAILED', 'Dữ liệu đầu vào không hợp lệ.', errs),
            state,
            method,
            pathname,
          );
          return;
        }

        const assets = ['LAP-001', 'PRJ-002', 'KIT-SPIKE-012'];
        const instructorName =
          body.instructor_code === 'EMP-GV-012' ? 'Lê Hoàng Nam' : `Giảng viên ${body.instructor_code}`;
        pushTelegramMessage(state, {
          channel: 'INSTRUCTOR',
          category: 'CHECKIN',
          title: `Check-in /checkin ${body.instructor_code}`,
          text: [
            '✅ Check-in thành công!',
            `Giảng viên: ${instructorName} (${body.instructor_code})`,
            `Lớp học: ${body.classroom_code} · Buổi: ${body.session_code}`,
            `Thiết bị sẵn sàng: ${assets.join(', ')}`,
          ].join('\n'),
        });

        sendJson(
          res,
          200,
          envelopeSuccess(
            {
              session_code: body.session_code,
              classroom_code: body.classroom_code,
              instructor_code: body.instructor_code,
              instructor_name: instructorName,
              assigned_assets: assets,
              attendance_status: 'IN_PROGRESS',
            },
            'CHECKIN_RECORDED',
            'Ghi nhận check-in giảng viên thành công.',
          ),
          state,
          method,
          pathname,
          '/checkin -> Odoo HRM simulated',
        );
        persistState();
        return;
      }

      // 404 fallback
      sendJson(
        res,
        404,
        envelopeError('ERR_NOT_FOUND', `Không tìm thấy đường dẫn ${method} ${pathname}.`),
        state,
        method,
        pathname,
      );
    } catch (err) {
      if (err && err.message === 'INVALID_JSON') {
        sendJson(
          res,
          400,
          envelopeError('ERR_BAD_REQUEST', 'Cú pháp JSON không hợp lệ.'),
          state,
          method,
          pathname,
        );
        return;
      }
      sendJson(
        res,
        500,
        envelopeError('ERR_INTERNAL_SERVER', (err && err.message) || 'Lỗi hệ thống nội bộ.'),
        state,
        method,
        pathname,
      );
    }
  });

  server.on('close', clearAllTimers);
  return server;
}

if (require.main === module) {
  const dataFilePath = process.env.HUB_DEMO_DATA_FILE || path.join(__dirname, 'data', 'state.json');
  const server = createDemoServer({
    persist: true,
    dataFilePath,
  });
  server.listen(DEFAULT_PORT, () => {
    console.log(`\nOmnichannel Hub Standalone Demo listening at http://localhost:${DEFAULT_PORT}`);
    console.log(`Demo X-Internal-Api-Key: ${DEFAULT_INTERNAL_SECRET}`);
    console.log(`Atomic Persistence: ENABLED -> ${path.resolve(dataFilePath)}`);
    console.log(`Zero dependencies — Node.js stdlib only (simulated Redis / BullMQ / Odoo / Telegram MOCK_MODE)\n`);
  });
}

module.exports = { createDemoServer, DEFAULT_INTERNAL_SECRET };
