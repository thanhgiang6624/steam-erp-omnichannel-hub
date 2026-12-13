import { Processor, WorkerHost } from '@nestjs/bullmq';
import { HttpException, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { OdooClientService } from '../common/odoo/odoo-client.service';
import { RedisService } from '../common/redis/redis.service';
import { TelegramBotService } from '../telegram-bot/telegram-bot.service';
import { CreateEnrollmentDto } from './dto/create-enrollment.dto';
import { CachedEnrollmentStatus } from './enrollment.controller';

/**
 * BullMQ worker forwarding queued enrollments to Odoo and triggering Telegram approvals for BR-01.
 */
@Processor('enrollment_queue')
export class EnrollmentProcessor extends WorkerHost {
  private readonly logger = new Logger(EnrollmentProcessor.name);

  constructor(
    private readonly odooClient: OdooClientService,
    private readonly redisService: RedisService,
    private readonly telegramBotService: TelegramBotService,
  ) {
    super();
  }

  async process(job: Job<CreateEnrollmentDto>): Promise<CachedEnrollmentStatus> {
    const dto = job.data;
    const cacheKey = `enrollment:status:${dto.idempotency_key}`;
    this.logger.log(
      `Processing enrollment job=${job.id} idempotency_key=${dto.idempotency_key}`,
    );

    try {
      const { status, body } = await this.odooClient.createEnrollment(
        dto,
        dto.idempotency_key,
      );

      let telegramMessageId: number | undefined;
      const isPendingApproval =
        status === 202 || body.code === 'PENDING_CREDIT_APPROVAL';

      if (isPendingApproval && body.data) {
        const approvalNotification =
          await this.telegramBotService.sendApprovalNotification({
            approval_request_id:
              body.data.approval_request_id || `APR-${dto.idempotency_key}`,
            approval_type: 'TUITION_CREDIT_LIMIT',
            reference_code: body.data.order_name || String(body.data.order_id),
            student_code: body.data.student_code,
            student_name: dto.student.full_name,
            requested_debt: body.data.requested_debt,
            credit_limit: body.data.credit_limit,
            order_id: body.data.order_id,
          });
        telegramMessageId = approvalNotification.telegram_message_id;
      }

      const cachedResult: CachedEnrollmentStatus = {
        idempotency_key: dto.idempotency_key,
        job_id: String(job.id ?? dto.idempotency_key),
        status: body.data?.status || (isPendingApproval ? 'PENDING_APPROVAL' : 'CONFIRMED'),
        odoo_code: body.code,
        odoo_message: body.message,
        data: body.data,
        telegram_message_id: telegramMessageId,
        updated_at: new Date().toISOString(),
      };

      await this.redisService.setCachedResult(cacheKey, cachedResult, 86400);
      return cachedResult;
    } catch (error) {
      const errorInfo = this.extractErrorInfo(error);
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;

      if (isFinalAttempt) {
        const failedStatus: CachedEnrollmentStatus = {
          idempotency_key: dto.idempotency_key,
          job_id: String(job.id ?? dto.idempotency_key),
          status: 'FAILED',
          error: errorInfo,
          updated_at: new Date().toISOString(),
        };
        await this.redisService.setCachedResult(cacheKey, failedStatus, 86400);
      }

      this.logger.error(
        `Enrollment job=${job.id} failed (attempt ${job.attemptsMade + 1}/${maxAttempts}): ${errorInfo.message}`,
      );
      throw error;
    }
  }

  private extractErrorInfo(error: unknown): { code: string; message: string } {
    if (error instanceof HttpException) {
      const resp = error.getResponse() as { code?: string; message?: string };
      return {
        code: resp?.code || 'ERR_ODOO_REQUEST_FAILED',
        message: resp?.message || error.message,
      };
    }
    if (error instanceof Error) {
      return { code: 'ERR_ENROLLMENT_PROCESSING', message: error.message };
    }
    return { code: 'ERR_ENROLLMENT_PROCESSING', message: String(error) };
  }
}
