import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { WebhookService } from '../src/webhook/webhook.service';
import { RedisService } from '../src/common/redis/redis.service';
import { OdooClientService } from '../src/common/odoo/odoo-client.service';
import { PaymentWebhookDto } from '../src/webhook/dto/payment-webhook.dto';

function createInMemoryRedisMock() {
  const store = new Map<string, string>();
  const redis = {
    store,
    releasedKeys: [] as string[],
    async acquireIdempotencyLock(key: string): Promise<boolean> {
      if (store.has(key)) {
        return false;
      }
      store.set(key, 'LOCKED');
      return true;
    },
    async setCachedResult(key: string, value: unknown): Promise<void> {
      store.set(key, JSON.stringify(value));
    },
    async getRawValue(key: string): Promise<string | null> {
      return store.get(key) ?? null;
    },
    async releaseLock(key: string): Promise<void> {
      redis.releasedKeys.push(key);
      store.delete(key);
    },
  };
  return redis;
}

const sampleDto: PaymentWebhookDto = {
  idempotency_key: 'PAY-VIETQR-TXN99887766',
  gateway: 'VIETQR',
  transaction_ref: 'FT2634699887766',
  order_name: 'SO-2026-01042',
  amount: 5500000,
  paid_at: '2026-12-12T07:35:12Z',
};

describe('WebhookService (TC-015..TC-018)', () => {
  it('TC-015 & TC-016: forwards first payment to Odoo and replays cached response on duplicate', async () => {
    const redis = createInMemoryRedisMock();
    let odooCalls = 0;

    const odooMock = {
      async forwardPaymentWebhook() {
        odooCalls += 1;
        return {
          status: 200,
          body: {
            success: true,
            code: 'PAYMENT_RECORDED',
            message: 'OK',
            data: {
              order_name: 'SO-2026-01042',
              payment_id: 508,
              remaining_debt: 0,
              order_status: 'PAID_FULL',
              einvoice_triggered: true,
            },
            timestamp: '2026-12-12T07:35:13Z',
          },
        };
      },
    };

    const service = new WebhookService(
      redis as unknown as RedisService,
      odooMock as unknown as OdooClientService,
    );

    const first = await service.processPaymentWebhook(sampleDto);
    assert.equal(first.code, 'PAYMENT_RECORDED');
    assert.equal(first.data?.order_status, 'PAID_FULL');
    assert.equal(odooCalls, 1);

    const second = await service.processPaymentWebhook(sampleDto);
    assert.equal(second.code, 'PAYMENT_RECORDED');
    assert.equal(second.data?.payment_id, 508);
    assert.equal(odooCalls, 1, 'Duplicate webhook must NOT call Odoo again');
  });

  it('TC-017: throws ConflictException (409) when lock is still LOCKED', async () => {
    const redis = createInMemoryRedisMock();
    redis.store.set('idempotency:payment:PAY-CONCURRENT-01', 'LOCKED');

    const service = new WebhookService(
      redis as unknown as RedisService,
      {} as unknown as OdooClientService,
    );

    await assert.rejects(
      () =>
        service.processPaymentWebhook({
          ...sampleDto,
          idempotency_key: 'PAY-CONCURRENT-01',
        }),
      (err: unknown) => {
        assert.ok(err instanceof ConflictException);
        const resp = err.getResponse() as { code?: string };
        assert.equal(resp.code, 'ERR_PAYMENT_IN_PROGRESS');
        return true;
      },
    );
  });

  it('TC-018: releases Redis lock on upstream Odoo error so retries can succeed', async () => {
    const redis = createInMemoryRedisMock();
    let attempt = 0;

    const odooMock = {
      async forwardPaymentWebhook() {
        attempt += 1;
        if (attempt === 1) {
          throw new Error('Odoo timeout');
        }
        return {
          status: 200,
          body: {
            success: true,
            code: 'PAYMENT_RECORDED',
            message: 'Recovered',
            data: {
              order_name: 'SO-2026-01042',
              payment_id: 509,
              remaining_debt: 0,
              order_status: 'PAID_FULL',
              einvoice_triggered: true,
            },
            timestamp: '2026-12-12T07:35:15Z',
          },
        };
      },
    };

    const service = new WebhookService(
      redis as unknown as RedisService,
      odooMock as unknown as OdooClientService,
    );

    await assert.rejects(() =>
      service.processPaymentWebhook({ ...sampleDto, idempotency_key: 'PAY-RETRY-01' }),
    );
    assert.deepEqual(redis.releasedKeys, ['idempotency:payment:PAY-RETRY-01']);

    const retry = await service.processPaymentWebhook({
      ...sampleDto,
      idempotency_key: 'PAY-RETRY-01',
    });
    assert.equal(retry.data?.payment_id, 509);
  });

  it('throws BadRequestException when gateway is missing', async () => {
    const redis = createInMemoryRedisMock();
    const service = new WebhookService(
      redis as unknown as RedisService,
      {} as unknown as OdooClientService,
    );

    await assert.rejects(
      () => service.processPaymentWebhook({ ...sampleDto, gateway: '   ' }),
      BadRequestException,
    );
  });
});
