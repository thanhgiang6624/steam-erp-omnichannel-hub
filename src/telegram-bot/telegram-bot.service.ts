import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Markup, Telegraf } from 'telegraf';
import { ApiEnvelope } from '../common/dto/api-response.dto';
import {
  OdooApprovalDecisionData,
  OdooClientService,
  OdooInstructorCheckinData,
} from '../common/odoo/odoo-client.service';
import { RedisService } from '../common/redis/redis.service';
import {
  AssetMaintenanceAlertDto,
  SimulateApprovalDto,
  SimulateCheckinDto,
} from './dto/notification.dto';

export interface ApprovalNotificationPayload {
  approval_request_id: string;
  approval_type?: string;
  reference_code: string;
  student_code?: string;
  student_name?: string;
  requested_debt?: number;
  credit_limit?: number;
  order_id?: number;
}

interface StoredApprovalContext {
  approval_request_id: string;
  approval_type: string;
  reference_code: string;
}

/**
 * Manages Telegram Bot notifications, remote approval workflows, and instructor check-ins.
 * Operates in safe MOCK_MODE whenever TELEGRAM_BOT_TOKEN is empty or set to 'dummy_token'.
 */
@Injectable()
export class TelegramBotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotService.name);
  private readonly botToken: string;
  private readonly mockMode: boolean;
  private readonly managerChatId: string;
  private readonly techChatId: string;
  private bot: Telegraf | null = null;
  private mockMessageCounter = 99400;

  constructor(
    private readonly configService: ConfigService,
    private readonly odooClient: OdooClientService,
    private readonly redisService: RedisService,
  ) {
    this.botToken = (
      this.configService.get<string>('TELEGRAM_BOT_TOKEN') || ''
    ).trim();
    this.mockMode =
      this.botToken.length === 0 ||
      this.botToken.toLowerCase() === 'dummy_token';
    this.managerChatId = (
      this.configService.get<string>('TELEGRAM_MANAGER_CHAT_ID') || ''
    ).trim();
    this.techChatId = (
      this.configService.get<string>('TELEGRAM_TECH_CHAT_ID') || ''
    ).trim();
  }

  onModuleInit(): void {
    if (this.mockMode) {
      this.logger.warn(
        'TelegramBotService running in MOCK_MODE (TELEGRAM_BOT_TOKEN is empty or dummy_token). Messages will be logged instead of sent to Telegram API.',
      );
      return;
    }

    this.bot = new Telegraf(this.botToken);
    this.registerHandlers(this.bot);

    this.bot.launch().then(
      () => {
        this.logger.log('Telegraf bot polling started successfully.');
      },
      (err: Error) => {
        this.logger.error(
          `Failed to launch Telegraf polling (falling back gracefully): ${err.message}`,
        );
      },
    );
  }

  onModuleDestroy(): void {
    if (this.bot) {
      this.bot.stop('SIGTERM');
    }
  }

  isMockMode(): boolean {
    return this.mockMode;
  }

  /**
   * Dispatches remote credit/procurement approval notification with inline buttons.
   */
  async sendApprovalNotification(
    payload: ApprovalNotificationPayload,
  ): Promise<{ telegram_message_id: number; mode: 'MOCK' | 'LIVE' }> {
    const context: StoredApprovalContext = {
      approval_request_id: payload.approval_request_id,
      approval_type: payload.approval_type || 'TUITION_CREDIT_LIMIT',
      reference_code: payload.reference_code,
    };

    await this.redisService.setCachedResult(
      this.approvalContextKey(payload.approval_request_id),
      context,
      86400 * 7,
    );

    const text = this.formatApprovalMessage(payload);
    const approveCallback = `APR:APPROVED:${payload.approval_request_id}`;
    const rejectCallback = `APR:REJECTED:${payload.approval_request_id}`;

    if (this.mockMode || !this.bot || !this.managerChatId) {
      const msgId = this.nextMockMessageId();
      this.logger.log(
        `[TELEGRAM MOCK][Approval -> Manager:${this.managerChatId || 'UNCONFIGURED'}][msg_id=${msgId}]\n${text}\nButtons: [Phê duyệt (${approveCallback})] [Từ chối (${rejectCallback})]`,
      );
      return { telegram_message_id: msgId, mode: 'MOCK' };
    }

    const sent = await this.bot.telegram.sendMessage(this.managerChatId, text, {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [
          Markup.button.callback('✅ Phê duyệt', approveCallback),
          Markup.button.callback('❌ Từ chối', rejectCallback),
        ],
      ]),
    });

    return { telegram_message_id: sent.message_id, mode: 'LIVE' };
  }

  /**
   * Dispatches Asset Maintenance alerts (API_SPEC 1.4) or AP 3-Way Matching discrepancy alerts.
   */
  async sendAssetMaintenanceAlert(
    dto: AssetMaintenanceAlertDto,
  ): Promise<{ alert_id: string; telegram_message_id: number; mode: 'MOCK' | 'LIVE' }> {
    const isApDiscrepancy =
      dto.maintenance_type === 'AP_RECONCILIATION_DISCREPANCY' ||
      Boolean(dto.reconciliation_id || dto.po_number || dto.discrepancies?.length);

    const targetChatId = isApDiscrepancy
      ? this.managerChatId || this.techChatId
      : this.techChatId || this.managerChatId;

    const formattedText = isApDiscrepancy
      ? this.formatApDiscrepancyMessage(dto)
      : this.formatAssetMaintenanceMessage(dto);

    if (this.mockMode || !this.bot || !targetChatId) {
      const msgId = this.nextMockMessageId();
      this.logger.log(
        `[TELEGRAM MOCK][${isApDiscrepancy ? 'AP Discrepancy' : 'Asset Maintenance'} -> Chat:${targetChatId || 'UNCONFIGURED'}][msg_id=${msgId}]\n${formattedText}`,
      );
      return {
        alert_id: dto.alert_id,
        telegram_message_id: msgId,
        mode: 'MOCK',
      };
    }

    const sent = await this.bot.telegram.sendMessage(targetChatId, formattedText, {
      parse_mode: 'HTML',
    });

    return {
      alert_id: dto.alert_id,
      telegram_message_id: sent.message_id,
      mode: 'LIVE',
    };
  }

  /**
   * Submits an approval decision (from Telegram inline callback or /simulate-approval) to Odoo.
   */
  async handleApprovalDecision(
    dto: SimulateApprovalDto,
  ): Promise<{ status: number; body: ApiEnvelope<OdooApprovalDecisionData> }> {
    const stored = await this.redisService.getCachedResult<StoredApprovalContext>(
      this.approvalContextKey(dto.approval_request_id),
    );

    return this.odooClient.submitApprovalDecision({
      approval_request_id: dto.approval_request_id,
      approval_type:
        dto.approval_type || stored?.approval_type || 'TUITION_CREDIT_LIMIT',
      reference_code: dto.reference_code || stored?.reference_code || dto.approval_request_id,
      decision: dto.decision,
      approver_telegram_id: dto.approver_telegram_id || '882910442',
      approver_name: dto.approver_name || 'Quản lý Chi nhánh (Telegram)',
      note: dto.note,
    });
  }

  /**
   * Submits an instructor check-in (from Telegram /checkin command or /simulate-checkin) to Odoo.
   */
  async handleInstructorCheckin(
    dto: SimulateCheckinDto,
  ): Promise<{ status: number; body: ApiEnvelope<OdooInstructorCheckinData> }> {
    return this.odooClient.submitInstructorCheckin({
      instructor_code: dto.instructor_code,
      classroom_code: dto.classroom_code,
      session_code: dto.session_code,
      checkin_time: dto.checkin_time || new Date().toISOString(),
      telegram_user_id: dto.telegram_user_id || '554433221',
    });
  }

  private registerHandlers(bot: Telegraf): void {
    bot.action(/^APR:(APPROVED|REJECTED):(.+)$/, async (ctx) => {
      const decision = ctx.match[1] as 'APPROVED' | 'REJECTED';
      const approvalRequestId = ctx.match[2];
      const fromUser = ctx.from;
      const approverName = [fromUser?.first_name, fromUser?.last_name]
        .filter(Boolean)
        .join(' ') || fromUser?.username || 'Manager';

      try {
        const stored = await this.redisService.getCachedResult<StoredApprovalContext>(
          this.approvalContextKey(approvalRequestId),
        );
        const result = await this.handleApprovalDecision({
          approval_request_id: approvalRequestId,
          approval_type: stored?.approval_type || 'TUITION_CREDIT_LIMIT',
          reference_code: stored?.reference_code || approvalRequestId,
          decision,
          approver_telegram_id: String(fromUser?.id || ''),
          approver_name: approverName,
          note: `Phê duyệt qua Telegram bởi ${approverName}`,
        });

        await ctx.answerCbQuery(`Đã xử lý: ${decision}`);
        await ctx.reply(
          `✅ Kết quả phê duyệt [${approvalRequestId}]: ${decision} -> Trạng thái chứng từ: ${result.body.data?.new_document_status || 'UPDATED'}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Telegram approval callback error: ${msg}`);
        await ctx.answerCbQuery('Lỗi đồng bộ Odoo!');
        await ctx.reply(`❌ Không thể cập nhật quyết định tới Odoo: ${msg}`);
      }
    });

    bot.command('checkin', async (ctx) => {
      const text = ctx.message?.text || '';
      const parts = text.trim().split(/\s+/);
      if (parts.length < 4) {
        await ctx.reply(
          'Cú pháp đúng: /checkin <instructor_code> <classroom_code> <session_code>\nVí dụ: /checkin EMP-GV-012 CLS-HN01-T7CN SES-20261212-01',
        );
        return;
      }

      const [, instructorCode, classroomCode, sessionCode] = parts;
      try {
        const result = await this.handleInstructorCheckin({
          instructor_code: instructorCode,
          classroom_code: classroomCode,
          session_code: sessionCode,
          checkin_time: new Date().toISOString(),
          telegram_user_id: String(ctx.from?.id || ''),
        });
        const assets = result.body.data?.assigned_assets?.join(', ') || 'Không có';
        await ctx.reply(
          `✅ Check-in thành công!\nGiảng viên: ${result.body.data?.instructor_name || instructorCode}\nBuổi học: ${sessionCode}\nThiết bị sẵn sàng: ${assets}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Telegram /checkin error: ${msg}`);
        await ctx.reply(`❌ Check-in thất bại: ${msg}`);
      }
    });
  }

  private formatApprovalMessage(payload: ApprovalNotificationPayload): string {
    const requestedDebt =
      payload.requested_debt !== undefined
        ? `${payload.requested_debt.toLocaleString('vi-VN')} VNĐ`
        : 'N/A';
    const creditLimit =
      payload.credit_limit !== undefined
        ? `${payload.credit_limit.toLocaleString('vi-VN')} VNĐ`
        : '5,000,000 VNĐ';

    return [
      '🔔 <b>YÊU CẦU PHÊ DUYỆT HẠN MỨC NỢ HỌC PHÍ (BR-01)</b>',
      `• Mã yêu cầu: <code>${payload.approval_request_id}</code>`,
      `• Chứng từ: <b>${payload.reference_code}</b>`,
      payload.student_code ? `• Mã học viên: <code>${payload.student_code}</code>` : null,
      payload.student_name ? `• Học viên: ${payload.student_name}` : null,
      `• Công nợ đề xuất: <b>${requestedDebt}</b>`,
      `• Hạn mức mặc định: ${creditLimit}`,
      'Vui lòng chọn hành động bên dưới:',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private formatAssetMaintenanceMessage(dto: AssetMaintenanceAlertDto): string {
    return [
      '🛠️ <b>CẢNH BÁO BẢO TRÌ THIẾT BỊ (AMS)</b>',
      `• Mã cảnh báo: <code>${dto.alert_id}</code>`,
      `• Thiết bị: <b>${dto.asset_name || dto.asset_code || 'N/A'}</b> (${dto.asset_code || 'N/A'})`,
      `• Cơ sở: ${dto.branch_name || 'N/A'}`,
      `• Loại bảo trì: ${dto.maintenance_type || 'PREVENTIVE_CYCLE'}`,
      `• Hạn bảo trì: ${dto.due_date || 'N/A'}`,
      `• Số giờ sử dụng: ${dto.usage_hours ?? 'N/A'} giờ`,
    ].join('\n');
  }

  private formatApDiscrepancyMessage(dto: AssetMaintenanceAlertDto): string {
    const discrepancyCount = dto.discrepancies?.length ?? 0;
    const detailText = dto.summary || dto.message;
    return [
      '🚨 <b>CẢNH BÁO SAI LỆCH ĐỐI SOÁT 3 CHIỀU (AP - BR-04)</b>',
      `• Mã cảnh báo: <code>${dto.alert_id}</code>`,
      dto.reconciliation_id ? `• Mã đối soát: <code>${dto.reconciliation_id}</code>` : null,
      dto.po_number ? `• Đơn mua hàng (PO): <b>${dto.po_number}</b>` : null,
      dto.supplier_invoice_number
        ? `• Số Hóa đơn NCC: <b>${dto.supplier_invoice_number}</b>`
        : null,
      dto.vendor_name ? `• Nhà cung cấp: ${dto.vendor_name}` : null,
      detailText ? `• Chi tiết: ${detailText}` : null,
      `• Số dòng sai lệch: ${discrepancyCount}`,
      discrepancyCount > 0
        ? `• Dữ liệu: <code>${JSON.stringify(dto.discrepancies)}</code>`
        : null,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private approvalContextKey(approvalRequestId: string): string {
    return `tg:approval:${approvalRequestId}`;
  }

  private nextMockMessageId(): number {
    this.mockMessageCounter += 1;
    return this.mockMessageCounter;
  }
}
