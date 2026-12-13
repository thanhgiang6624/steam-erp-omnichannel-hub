import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiEnvelope } from '../common/dto/api-response.dto';
import { OdooPaymentResponseData } from '../common/odoo/odoo-client.service';
import { PaymentWebhookDto } from './dto/payment-webhook.dto';
import { WebhookService } from './webhook.service';

/**
 * Receives payment gateway webhooks (generic, VietQR, MoMo) with strict idempotency.
 */
@Controller('api/v1/hub/webhooks')
export class WebhookController {
  constructor(private readonly webhookService: WebhookService) {}

  @Post('payment')
  @HttpCode(HttpStatus.OK)
  async handleGenericPayment(
    @Body() dto: PaymentWebhookDto,
  ): Promise<ApiEnvelope<OdooPaymentResponseData>> {
    return this.webhookService.processPaymentWebhook(dto);
  }

  @Post('vietqr')
  @HttpCode(HttpStatus.OK)
  async handleVietQrWebhook(
    @Body() dto: PaymentWebhookDto,
  ): Promise<ApiEnvelope<OdooPaymentResponseData>> {
    return this.webhookService.processPaymentWebhook(dto, dto.gateway || 'VIETQR');
  }

  @Post('momo')
  @HttpCode(HttpStatus.OK)
  async handleMomoWebhook(
    @Body() dto: PaymentWebhookDto,
  ): Promise<ApiEnvelope<OdooPaymentResponseData>> {
    return this.webhookService.processPaymentWebhook(dto, dto.gateway || 'MOMO');
  }
}
