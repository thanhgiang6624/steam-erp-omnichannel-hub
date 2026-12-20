import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { NotFoundException } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { EnrollmentController } from '../src/enrollment/enrollment.controller';
import { EnrollmentProcessor } from '../src/enrollment/enrollment.processor';
import { CreateEnrollmentDto } from '../src/enrollment/dto/create-enrollment.dto';
import { RedisService } from '../src/common/redis/redis.service';
import { OdooClientService } from '../src/common/odoo/odoo-client.service';
import { TelegramBotService } from '../src/telegram-bot/telegram-bot.service';

const baseEnrollment: CreateEnrollmentDto = {
  idempotency_key: 'ENR-TEST-001',
  source_channel: 'LANDING_PAGE_STEAM',
  student: {
    full_name: 'Nguyễn Minh Khôi',
    phone: '0912345678',
    email: 'khoi.nm@example.com',
    parent_name: 'Nguyễn Văn Hùng',
    parent_phone: '0987654321',
  },
  course_code: 'STEAM-ROBOTICS-101',
  classroom_code: 'CLS-HN01-T7CN',
  tuition_fee: 8500000,
  paid_amount: 3000000,
  payment_method: 'VIETQR',
};

describe('EnrollmentController & EnrollmentProcessor (TC-001..TC-003, TC-006)', () => {
  it('TC-001 & TC-002 & TC-003: enqueues once, deduplicates non-FAILED keys, and returns 404 for unknown key', async () => {
    const cache = new Map<string, unknown>();
    const addedJobs: Array<{ name: string; id: string }> = [];

    const queueMock = {
      async add(name: string, _data: CreateEnrollmentDto, opts: { jobId: string }) {
        addedJobs.push({ name, id: opts.jobId });
        return { id: opts.jobId };
      },
    };
    const redisMock = {
      async getCachedResult<T>(key: string): Promise<T | null> {
        return (cache.get(key) as T) ?? null;
      },
      async setCachedResult(key: string, val: unknown): Promise<void> {
        cache.set(key, val);
      },
    };

    const controller = new EnrollmentController(
      queueMock as unknown as Queue<CreateEnrollmentDto>,
      redisMock as unknown as RedisService,
    );

    const first = await controller.enqueueEnrollment(baseEnrollment);
    assert.equal(first.code, 'ENROLLMENT_QUEUED');
    assert.equal(first.data?.status, 'QUEUED');
    assert.equal(addedJobs.length, 1);

    const second = await controller.enqueueEnrollment(baseEnrollment);
    assert.equal(second.code, 'ENROLLMENT_QUEUED');
    assert.equal(addedJobs.length, 1, 'Duplicate idempotency_key must not enqueue a second job');

    const statusResp = await controller.getEnrollmentStatus('ENR-TEST-001');
    assert.equal(statusResp.data?.idempotency_key, 'ENR-TEST-001');

    await assert.rejects(
      () => controller.getEnrollmentStatus('UNKNOWN-KEY'),
      NotFoundException,
    );
  });

  it('TC-006: processor triggers Telegram approval notification when Odoo returns PENDING_CREDIT_APPROVAL', async () => {
    const cache = new Map<string, unknown>();
    const approvalNotifications: unknown[] = [];

    const odooMock = {
      async createEnrollment() {
        return {
          status: 202,
          body: {
            success: true,
            code: 'PENDING_CREDIT_APPROVAL',
            message: 'Pending manager approval',
            data: {
              order_id: 1042,
              order_name: 'SO-2026-01042',
              student_code: 'STU-0089',
              requested_debt: 5500000,
              credit_limit: 5000000,
              status: 'PENDING_APPROVAL',
              approval_request_id: 'APR-2026-0055',
            },
            timestamp: '2026-12-12T07:30:00Z',
          },
        };
      },
    };
    const redisMock = {
      async setCachedResult(key: string, val: unknown): Promise<void> {
        cache.set(key, val);
      },
    };
    const telegramMock = {
      async sendApprovalNotification(payload: unknown) {
        approvalNotifications.push(payload);
        return { telegram_message_id: 99401, mode: 'MOCK' as const };
      },
    };

    const processor = new EnrollmentProcessor(
      odooMock as unknown as OdooClientService,
      redisMock as unknown as RedisService,
      telegramMock as unknown as TelegramBotService,
    );

    const job = {
      id: 'ENR-TEST-001',
      data: baseEnrollment,
      opts: { attempts: 3 },
      attemptsMade: 0,
    } as unknown as Job<CreateEnrollmentDto>;

    const result = await processor.process(job);
    assert.equal(result.status, 'PENDING_APPROVAL');
    assert.equal(result.telegram_message_id, 99401);
    assert.equal(approvalNotifications.length, 1);
  });

  it('caches FAILED status on final BullMQ attempt failure', async () => {
    const cache = new Map<string, { status: string; error?: { code: string } }>();
    const odooMock = {
      async createEnrollment() {
        throw new Error('Connection refused');
      },
    };
    const redisMock = {
      async setCachedResult(key: string, val: { status: string }): Promise<void> {
        cache.set(key, val);
      },
    };
    const processor = new EnrollmentProcessor(
      odooMock as unknown as OdooClientService,
      redisMock as unknown as RedisService,
      {} as unknown as TelegramBotService,
    );

    const finalJob = {
      id: 'ENR-FAIL-01',
      data: { ...baseEnrollment, idempotency_key: 'ENR-FAIL-01' },
      opts: { attempts: 3 },
      attemptsMade: 2,
    } as unknown as Job<CreateEnrollmentDto>;

    await assert.rejects(() => processor.process(finalJob));
    const cached = cache.get('enrollment:status:ENR-FAIL-01');
    assert.equal(cached?.status, 'FAILED');
  });
});
