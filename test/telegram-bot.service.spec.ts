import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TelegramBotService } from '../src/telegram-bot/telegram-bot.service';
import { OdooClientService } from '../src/common/odoo/odoo-client.service';
import { RedisService } from '../src/common/redis/redis.service';
import { AssetMaintenanceAlertDto } from '../src/telegram-bot/dto/notification.dto';

function createConfigMock(values: Record<string, string> = {}): ConfigService {
  return {
    get<T = string>(key: string): T | undefined {
      return values[key] as unknown as T;
    },
  } as unknown as ConfigService;
}

describe('TelegramBotService & Notification DTOs (TC-039, TC-048, BUG-001)', () => {
  it('activates MOCK_MODE when TELEGRAM_BOT_TOKEN is dummy_token or empty', () => {
    const service = new TelegramBotService(
      createConfigMock({ TELEGRAM_BOT_TOKEN: 'dummy_token' }),
      {} as unknown as OdooClientService,
      {} as unknown as RedisService,
    );
    assert.equal(service.isMockMode(), true);
  });

  it('TC-039 (BUG-001 regression): ValidationPipe preserves Java message & summary fields and formats AP alert', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });

    const transformed = (await pipe.transform(
      {
        alert_id: 'AP-DISC-REC-001',
        maintenance_type: 'AP_RECONCILIATION_DISCREPANCY',
        reconciliation_id: 'REC-20261212-0019',
        po_number: 'PO-2026-0032',
        supplier_invoice_number: '0000843',
        message: 'Phát hiện sai lệch 8 vs 10',
        discrepancies: [{ product_code: 'KIT-SPIKE-PRIME', reason: 'QUANTITY_EXCEEDS_GRN' }],
      },
      { type: 'body', metatype: AssetMaintenanceAlertDto },
    )) as AssetMaintenanceAlertDto;

    assert.equal(transformed.message, 'Phát hiện sai lệch 8 vs 10');

    const service = new TelegramBotService(
      createConfigMock({ TELEGRAM_BOT_TOKEN: 'dummy_token' }),
      {} as unknown as OdooClientService,
      {} as unknown as RedisService,
    );

    const formatted = (
      service as unknown as { formatApDiscrepancyMessage(dto: AssetMaintenanceAlertDto): string }
    ).formatApDiscrepancyMessage(transformed);

    assert.match(formatted, /Phát hiện sai lệch 8 vs 10/);
    assert.match(formatted, /PO-2026-0032/);

    const dispatched = await service.sendAssetMaintenanceAlert(transformed);
    assert.equal(dispatched.mode, 'MOCK');
    assert.equal(dispatched.alert_id, 'AP-DISC-REC-001');
  });

  it('TC-048: handleInstructorCheckin forwards payload to OdooClientService', async () => {
    let capturedPayload: Record<string, unknown> | undefined;
    const odooMock = {
      async submitInstructorCheckin(payload: Record<string, unknown>) {
        capturedPayload = payload;
        return {
          status: 200,
          body: {
            success: true,
            code: 'CHECKIN_RECORDED',
            message: 'OK',
            data: {
              session_code: 'SES-20261212-01',
              instructor_name: 'Lê Hoàng Nam',
              assigned_assets: ['LAP-001', 'PRJ-002'],
              attendance_status: 'IN_PROGRESS',
            },
            timestamp: '2026-12-12T07:50:01Z',
          },
        };
      },
    };

    const service = new TelegramBotService(
      createConfigMock({ TELEGRAM_BOT_TOKEN: 'dummy_token' }),
      odooMock as unknown as OdooClientService,
      {} as unknown as RedisService,
    );

    const res = await service.handleInstructorCheckin({
      instructor_code: 'EMP-GV-012',
      classroom_code: 'CLS-HN01-T7CN',
      session_code: 'SES-20261212-01',
    });

    assert.equal(capturedPayload?.instructor_code, 'EMP-GV-012');
    assert.equal(res.body.code, 'CHECKIN_RECORDED');
    assert.deepEqual(res.body.data?.assigned_assets, ['LAP-001', 'PRJ-002']);
  });
});
