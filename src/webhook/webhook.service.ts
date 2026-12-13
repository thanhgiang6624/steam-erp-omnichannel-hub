import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ApiEnvelope, ApiResponse } from '../common/dto/api-response.dto';
import {
  OdooClientService,
  OdooPaymentResponseData,
} from '../common/odoo/odoo-client.service';
import { RedisService } from '../common/redis/redis.service';
import { PaymentWebhookDto } from './dto/payment-webhook.dto';

const PAYMENT_CACHE_TTL_SECONDS = 86400; // 24 hours
const PAYMENT_LOCK_TTL_SECONDS = 60;

/**
 * Enforces Redis SET NX EX idempotency for bank/e-wallet payment webhooks (FR-OMS-04).
 */
@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly redisService: RedisService,
    private readonly odooClient: OdooClientService,
  ) {}

  async processPaymentWebhook(
    dto: PaymentWebhookDto,
    forcedGateway?: string,
  ): Promise<ApiEnvelope<OdooPaymentResponseData>> {
    const gateway = (forcedGateway || dto.gateway || '').trim();
    if (!gateway) {
      throw new BadRequestException({
        code: 'ERR_VALIDATION_FAILED',
        message: 'Trường gateway là bắt buộc.',
        errors: [{ field: 'gateway', detail: 'gateway should not be empty' }],
      });
    }

    const redisKey = `idempotency:payment:${dto.idempotency_key}`;
    const lockAcquired = await this.redisService.acquireIdempotencyLock(
      redisKey,
      PAYMENT_LOCK_TTL_SECONDS,
    );

    if (!lockAcquired) {
      return this.handleExistingIdempotencyKey(redisKey, dto.idempotency_key);
    }

    try {
      this.logger.log(
        `Forwarding payment webhook key=${dto.idempotency_key} gateway=${gateway} order=${dto.order_name}`,
      );
      const upstream = await this.odooClient.forwardPaymentWebhook(
        {
          idempotency_key: dto.idempotency_key,
          gateway,
          transaction_ref: dto.transaction_ref,
          order_name: dto.order_name,
          amount: dto.amount,
          paid_at: dto.paid_at,
        },
        dto.idempotency_key,
      );

      const envelope = upstream.body?.data
        ? upstream.body
        : ApiResponse.success(
            upstream.body as unknown as OdooPaymentResponseData,
            'PAYMENT_RECORDED',
            'Ghi nhận thanh toán thành công.',
          );

      await this.redisService.setCachedResult(
        redisKey,
        envelope,
        PAYMENT_CACHE_TTL_SECONDS,
      );
      return envelope;
    } catch (error) {
      // Release lock so transient network/Odoo errors can be safely retried by the gateway.
      await this.redisService.releaseLock(redisKey);
      throw error;
    }
  }

  private async handleExistingIdempotencyKey(
    redisKey: string,
    idempotencyKey: string,
  ): Promise<ApiEnvelope<OdooPaymentResponseData>> {
    const rawValue = await this.redisService.getRawValue(redisKey);

    if (rawValue === 'LOCKED' || rawValue === null) {
      throw new ConflictException({
        code: 'ERR_PAYMENT_IN_PROGRESS',
        message: `Giao dịch với idempotency_key '${idempotencyKey}' đang được xử lý.`,
        errors: [
          {
            field: 'idempotency_key',
            detail: 'Concurrent duplicate request while payment lock is active',
          },
        ],
      });
    }

    this.logger.log(
      `Idempotent hit for payment key=${idempotencyKey}. Returning cached response without calling Odoo.`,
    );
    return JSON.parse(rawValue) as ApiEnvelope<OdooPaymentResponseData>;
  }
}
