import { InjectQueue } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { ApiEnvelope, ApiResponse } from '../common/dto/api-response.dto';
import { RedisService } from '../common/redis/redis.service';
import { CreateEnrollmentDto } from './dto/create-enrollment.dto';

export interface CachedEnrollmentStatus {
  idempotency_key: string;
  job_id: string;
  status: string;
  odoo_code?: string;
  odoo_message?: string;
  data?: unknown;
  telegram_message_id?: number;
  error?: { code: string; message: string };
  updated_at: string;
}

export interface EnrollmentQueuedData {
  idempotency_key: string;
  job_id: string;
  status: string;
}

/**
 * Absorbs landing page enrollment bursts into BullMQ for reliable async processing.
 */
@Controller('api/v1/hub/enrollments')
export class EnrollmentController {
  constructor(
    @InjectQueue('enrollment_queue')
    private readonly enrollmentQueue: Queue<CreateEnrollmentDto>,
    private readonly redisService: RedisService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async enqueueEnrollment(
    @Body() dto: CreateEnrollmentDto,
  ): Promise<ApiEnvelope<EnrollmentQueuedData>> {
    const cacheKey = this.statusCacheKey(dto.idempotency_key);
    const existing = await this.redisService.getCachedResult<CachedEnrollmentStatus>(
      cacheKey,
    );

    if (existing && existing.status !== 'FAILED') {
      return ApiResponse.success(
        {
          idempotency_key: dto.idempotency_key,
          job_id: existing.job_id || dto.idempotency_key,
          status: existing.status,
        },
        'ENROLLMENT_QUEUED',
        'Đơn đăng ký đã được tiếp nhận trước đó và đang trong trạng thái xử lý.',
      );
    }

    const job = await this.enrollmentQueue.add('process-enrollment', dto, {
      jobId: dto.idempotency_key,
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000,
      },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });

    const initialStatus: CachedEnrollmentStatus = {
      idempotency_key: dto.idempotency_key,
      job_id: String(job.id ?? dto.idempotency_key),
      status: 'QUEUED',
      updated_at: new Date().toISOString(),
    };
    await this.redisService.setCachedResult(cacheKey, initialStatus, 86400);

    return ApiResponse.success(
      {
        idempotency_key: dto.idempotency_key,
        job_id: String(job.id ?? dto.idempotency_key),
        status: 'QUEUED',
      },
      'ENROLLMENT_QUEUED',
      'Đơn đăng ký khóa học đã được đưa vào hàng đợi xử lý.',
    );
  }

  @Get(':idempotencyKey')
  async getEnrollmentStatus(
    @Param('idempotencyKey') idempotencyKey: string,
  ): Promise<ApiEnvelope<CachedEnrollmentStatus>> {
    const cached = await this.redisService.getCachedResult<CachedEnrollmentStatus>(
      this.statusCacheKey(idempotencyKey),
    );

    if (!cached) {
      throw new NotFoundException({
        code: 'ERR_ENROLLMENT_NOT_FOUND',
        message: `Không tìm thấy thông tin đăng ký với idempotency_key '${idempotencyKey}'.`,
      });
    }

    return ApiResponse.success(
      cached,
      cached.odoo_code || 'SUCCESS',
      cached.odoo_message || 'Lấy trạng thái xử lý đơn đăng ký thành công.',
    );
  }

  private statusCacheKey(idempotencyKey: string): string {
    return `enrollment:status:${idempotencyKey}`;
  }
}
