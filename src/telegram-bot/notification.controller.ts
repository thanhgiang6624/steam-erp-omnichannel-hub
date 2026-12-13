import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiEnvelope, ApiResponse } from '../common/dto/api-response.dto';
import { InternalApiKeyGuard } from '../common/guards/internal-api-key.guard';
import {
  OdooApprovalDecisionData,
  OdooInstructorCheckinData,
} from '../common/odoo/odoo-client.service';
import {
  ApDiscrepancyAlertDto,
  AssetMaintenanceAlertDto,
  SimulateApprovalDto,
  SimulateCheckinDto,
} from './dto/notification.dto';
import { TelegramBotService } from './telegram-bot.service';

export interface NotificationDispatchedData {
  alert_id: string;
  telegram_message_id: number;
}

/**
 * Exposes internal notification webhooks (AMS / AP Discrepancy) and Telegram E2E simulation endpoints.
 */
@Controller('api/v1/hub')
export class NotificationController {
  constructor(private readonly telegramBotService: TelegramBotService) {}

  /**
   * API_SPEC 1.4: Receives Asset Maintenance alerts (or AP Discrepancy alerts) from Odoo / Project 3B.
   */
  @Post('notifications/asset-maintenance')
  @UseGuards(InternalApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  async dispatchAssetMaintenanceAlert(
    @Body() dto: AssetMaintenanceAlertDto,
  ): Promise<ApiEnvelope<NotificationDispatchedData>> {
    const result = await this.telegramBotService.sendAssetMaintenanceAlert(dto);
    const isApDiscrepancy =
      dto.maintenance_type === 'AP_RECONCILIATION_DISCREPANCY' ||
      Boolean(dto.reconciliation_id || dto.po_number || dto.discrepancies?.length);

    return ApiResponse.success(
      {
        alert_id: result.alert_id,
        telegram_message_id: result.telegram_message_id,
      },
      'NOTIFICATION_DISPATCHED',
      isApDiscrepancy
        ? 'Đã gửi cảnh báo sai lệch đối soát 3 chiều tới nhóm Telegram Kế toán.'
        : 'Đã gửi cảnh báo bảo trì tới nhóm Telegram Kỹ thuật & Vận hành.',
    );
  }

  /**
   * Dedicated alias endpoint for AP 3-Way Matching discrepancy alerts from Project 3B (Java).
   */
  @Post('notifications/ap-discrepancy')
  @UseGuards(InternalApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  async dispatchApDiscrepancyAlert(
    @Body() dto: ApDiscrepancyAlertDto,
  ): Promise<ApiEnvelope<NotificationDispatchedData>> {
    const normalized: AssetMaintenanceAlertDto = {
      alert_id: dto.alert_id || `AP-${dto.reconciliation_id}`,
      maintenance_type: 'AP_RECONCILIATION_DISCREPANCY',
      reconciliation_id: dto.reconciliation_id,
      po_number: dto.po_number,
      supplier_invoice_number: dto.supplier_invoice_number,
      vendor_name: dto.vendor_name,
      severity: dto.severity || 'HIGH',
      summary: dto.summary,
      discrepancies: dto.discrepancies,
    };

    const result = await this.telegramBotService.sendAssetMaintenanceAlert(normalized);
    return ApiResponse.success(
      {
        alert_id: result.alert_id,
        telegram_message_id: result.telegram_message_id,
      },
      'NOTIFICATION_DISPATCHED',
      'Đã gửi cảnh báo sai lệch đối soát 3 chiều tới nhóm Telegram Kế toán.',
    );
  }

  /**
   * Simulates clicking inline [Phê duyệt] / [Từ chối] button on Telegram in MOCK_MODE E2E tests.
   */
  @Post('telegram/simulate-approval')
  @HttpCode(HttpStatus.OK)
  async simulateApproval(
    @Body() dto: SimulateApprovalDto,
  ): Promise<ApiEnvelope<OdooApprovalDecisionData>> {
    const upstream = await this.telegramBotService.handleApprovalDecision(dto);
    return upstream.body;
  }

  /**
   * Simulates instructor sending /checkin command on Telegram in MOCK_MODE E2E tests.
   */
  @Post('telegram/simulate-checkin')
  @HttpCode(HttpStatus.OK)
  async simulateCheckin(
    @Body() dto: SimulateCheckinDto,
  ): Promise<ApiEnvelope<OdooInstructorCheckinData>> {
    const upstream = await this.telegramBotService.handleInstructorCheckin(dto);
    return upstream.body;
  }
}
